import pathlib, sys, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import feed  # noqa: E402

CONFIG = '''endpoints:
  - name: "FritzBox · INT"
    group: "Infrastruktur"
    url: "icmp://10.0.0.1"
  - name: "Nextcloud · INT"
    group: "Anwendungen"
    url: "icmp://10.0.0.10"
  - name: "Nextcloud · EXT"
    group: "Anwendungen"
    url: "https://cloud.example.org/status.php"
external-endpoints:
  - name: "Tailscale INT"   # Kommentar
    group: "Infrastruktur"
    token: "${GATUS_TAILSCALE_TOKEN}"
'''


def ep(name, group, key, results):
    return {"name": name, "group": group, "key": key, "results": results}


class FeedTest(unittest.TestCase):
    def test_order_kinds_and_names(self):
        order, kinds = feed.endpoint_order(CONFIG)
        self.assertEqual(order[:3], ["FritzBox · INT", "Nextcloud · INT", "Nextcloud · EXT"])
        self.assertEqual(kinds["Nextcloud · EXT"], "http")
        self.assertEqual(kinds["Tailscale INT"], "push")
        self.assertEqual(feed.display_name("Nextcloud · EXT"), "EXT Nextcloud")
        self.assertEqual(feed.display_name("Tailscale INT"), "INT Tailscale")

    def test_iso_ms_truncates_nanoseconds(self):
        self.assertEqual(feed.iso_ms("2026-11-25T08:59:25.986147639Z"), "2026-11-25T08:59:25.986Z")
        self.assertEqual(feed.iso_ms("2026-11-25T08:59:25Z"), "2026-11-25T08:59:25.000Z")
        self.assertIsNone(feed.iso_ms("kaputt"))

    def test_build_is_sanitized_and_ordered(self):
        order, kinds = feed.endpoint_order(CONFIG)
        statuses = [
            ep("Nextcloud · EXT", "Anwendungen", "anwendungen_nextcloud-·-ext", [
                {"timestamp": "2026-11-25T09:00:00.1Z", "success": True, "duration": 12_345_678, "hostname": "cloud.example.org", "status": 200},
                {"timestamp": "2026-11-25T09:01:00.1Z", "success": False, "duration": 30_000_000_000, "errors": ["dial tcp 10.0.0.10:443: refused"]},
            ]),
            ep("Nextcloud · INT", "Anwendungen", "anwendungen_nextcloud-·-int", []),
            ep("FritzBox · INT", "Infrastruktur", "infrastruktur_fritzbox-·-int", []),
        ]
        out = feed.build(statuses, {"anwendungen_nextcloud-·-ext": 0.5, "infrastruktur_fritzbox-·-int": 7.0}, order, kinds, "2026-11-25T09:01:10Z")
        self.assertEqual([g["name"] for g in out["publicGroupList"]], ["Infrastruktur", "Anwendungen"])
        self.assertEqual([m["name"] for m in out["publicGroupList"][1]["monitorList"]], ["INT Nextcloud", "EXT Nextcloud"])
        beats = out["heartbeatList"]["anwendungen_nextcloud---ext"]
        self.assertEqual(beats[0], {"time": "2026-11-25T09:00:00.100Z", "status": 1, "ping": 12.3})
        self.assertEqual(beats[1]["status"], 0)
        self.assertIsNone(beats[1]["ping"])
        self.assertEqual(out["uptimeList"], {"anwendungen_nextcloud---ext_24": 0.5})  # 7.0 ist ungültig
        text = repr(out)
        for leak in ("10.0.0", "cloud.example.org", "dial tcp", "errors", "hostname"):
            self.assertNotIn(leak, text)

    def test_pi_health_from_fake_sys(self):
        import tempfile, os
        root = tempfile.mkdtemp()
        def w(path, text):
            os.makedirs(os.path.dirname(root + path), exist_ok=True)
            open(root + path, "w").write(text)
        w("/proc/stat", "cpu  100 0 100 800 0 0 0 0 0 0\n")
        w("/proc/meminfo", "MemTotal: 1000 kB\nMemAvailable: 250 kB\nSwapTotal: 100 kB\nSwapFree: 100 kB\n")
        w("/proc/uptime", "3600.5 100.0\n")
        w("/sys/class/thermal/thermal_zone0/temp", "47078\n")
        w("/sys/class/hwmon/hwmon0/name", "cpu_thermal\n")
        w("/sys/class/hwmon/hwmon1/name", "rpi_volt\n")
        w("/sys/class/hwmon/hwmon1/in0_lcrit_alarm", "0\n")
        feed.SYS = root
        try:
            state = {}
            first = feed.pi_health(state, True, {"adguard": "ok"})
            self.assertIsNone(first["host"]["cpu_percent"])  # erster Lauf: noch kein Vergleich
            w("/proc/stat", "cpu  200 0 200 900 0 0 0 0 0 0\n")
            w("/sys/class/hwmon/hwmon1/in0_lcrit_alarm", "1\n")
            out = feed.pi_health(state, False, {"adguard": "ok"})
        finally:
            feed.SYS = ""
        self.assertEqual(out["host"]["cpu_percent"], 66.7)
        self.assertEqual(out["host"]["temperature_c"], 47.1)
        self.assertEqual(out["host"]["memory"]["available_bytes"], 250 * 1024)
        self.assertEqual(out["power"]["state"], "undervoltage")
        self.assertIsNotNone(out["power"]["undervoltage_seen_at"])
        self.assertEqual(out["services"], {"adguard": "ok", "gatus": "down"})
        w("/proc/42/comm", "tailscaled\n")
        feed.SYS = root
        try:
            self.assertEqual(feed.process_running("tailscaled"), "ok")
            self.assertEqual(feed.process_running("gibtsnicht"), "down")
        finally:
            feed.SYS = ""


if __name__ == "__main__":
    unittest.main()
