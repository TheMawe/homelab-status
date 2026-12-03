#!/usr/bin/env python3
"""Statusdaten für die öffentliche Statusoberfläche auf homelabpi.

Liest alle 30 s die lokale Gatus-API (nur 127.0.0.1) und schreibt eine bereinigte,
kleine `status.json` im bisherigen Kuma-Format (publicGroupList / heartbeatList /
uptimeList), damit die Oberfläche `uptime-kuma/dashboard/` unverändert rechnen kann.
Öffentlich landen nur Name, Bereich, Zeit, ok/Ausfall und Antwortzeit, keine
Hostnamen, URLs oder Fehlermeldungen. Die Gatus-API selbst bleibt LAN-intern (:8080).

Eigene Werte des Pi (Temperatur, CPU, RAM, SD-Karte, Stromversorgung, Dienste) landen in
`pi-health.json` (nur lokale Dateien in /proc und /sys, kein Befehl mit Rechten).

Zusätzlich wird `wyse-health.json` vom Proxmox-Host (LAN) übernommen, damit die
Seite auch die Wyse-Werte zeigt. Ist der Wyse weg, bleibt die alte Datei liegen und
altert in der Oberfläche über `collected_at` sichtbar aus (keine falschen Werte).

Nur Standardbibliothek. Läuft als systemd-Dienst `status-feed` (DynamicUser).
"""
import json, os, re, sys, tempfile, time, urllib.parse, urllib.request

GATUS = os.environ.get("GATUS_URL", "http://127.0.0.1:8080")
CONFIG = os.environ.get("GATUS_CONFIG", "/opt/gatus/config/config.yaml")
WYSE_HEALTH = os.environ.get("WYSE_HEALTH_URL", "http://proxmox.lan/_status-ui/wyse-health.json")
OUT = os.environ.get("OUT_DIR", "/run/status-feed")
INTERVAL = 30          # s, wie bisher der Abruf der Seite
UPTIME_EVERY = 300     # s, 24-h-Werte ändern sich langsam
RESULTS = 100          # Verlaufspunkte je Prüfung (60-s-Takt ≈ 100 min)
GROUP_ORDER = ["Infrastruktur", "Smart Home", "Sicherheit", "Anwendungen"]
SYS = os.environ.get("SYS_ROOT", "")  # nur für Tests: Wurzel für /proc und /sys


def slug(key):
    return re.sub(r"[^a-z0-9_-]+", "-", key.lower()).strip("-")


def endpoint_order(text):
    """Reihenfolge und Art der Prüfungen aus config.yaml (einfaches, festes Format)."""
    order, kinds, current = [], {}, None
    for line in text.splitlines():
        m = re.match(r'\s*- name:\s*"([^"]+)"', line)
        if m:
            current = m.group(1)
            order.append(current)
            continue
        if current:
            u = re.match(r'\s*url:\s*"?([a-z]+)://', line)
            if u:
                kinds[current] = "ping" if u.group(1) == "icmp" else "http"
            elif re.match(r"\s*token:", line):
                kinds[current] = "push"
    return order, kinds


def display_name(name):
    """'FritzBox · INT' bzw. 'Tailscale INT' -> 'INT …' (die Oberfläche bündelt über das Präfix)."""
    m = re.match(r"(.+?)\s*(?:·\s*)?(INT|EXT)$", name)
    return f"{m.group(2)} {m.group(1)}" if m else name


def iso_ms(stamp):
    """Gatus liefert Nanosekunden; auf Millisekunden kürzen (Safari parst sonst nicht)."""
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$", stamp or "")
    if not m:
        return None
    frac = ((m.group(2) or "") + "000")[:3]
    return f"{m.group(1)}.{frac}{'Z' if m.group(3) == 'Z' else m.group(3)}"


def build(statuses, uptimes, order, kinds, generated_at):
    rank = {name: i for i, name in enumerate(order)}
    groups = {}
    heartbeats, uptime = {}, {}
    for ep in statuses:
        name, group = ep.get("name"), ep.get("group") or "Sonstiges"
        if not isinstance(name, str) or not isinstance(ep.get("key"), str):
            continue
        mid = slug(ep["key"])
        beats = []
        for r in ep.get("results") or []:
            t = iso_ms(r.get("timestamp"))
            if not t:
                continue
            ok = r.get("success") is True
            dur = r.get("duration")
            ping = round(dur / 1e6, 1) if ok and isinstance(dur, (int, float)) and dur >= 0 else None
            beats.append({"time": t, "status": 1 if ok else 0, "ping": ping})
        heartbeats[mid] = beats
        u = uptimes.get(ep["key"])
        if isinstance(u, float) and 0 <= u <= 1:
            uptime[f"{mid}_24"] = u
        groups.setdefault(group, []).append((rank.get(name, 10**6), name, {"id": mid, "name": display_name(name), "type": kinds.get(name, "http")}))
    names = sorted(groups, key=lambda g: (GROUP_ORDER.index(g) if g in GROUP_ORDER else len(GROUP_ORDER), g))
    public = [{"id": slug(g), "name": g, "monitorList": [m for _, _, m in sorted(groups[g], key=lambda x: (x[0], x[1]))]} for g in names]
    return {"schema": 1, "source": "gatus@homelabpi", "generatedAt": generated_at,
            "publicGroupList": public, "incidents": [], "maintenanceList": [],
            "heartbeatList": heartbeats, "uptimeList": uptime}


def read(path):
    with open(SYS + path, encoding="ascii") as fh:
        return fh.read()


def hwmon(name):
    base = SYS + "/sys/class/hwmon"
    for entry in sorted(os.listdir(base)):
        try:
            if read(f"/sys/class/hwmon/{entry}/name").strip() == name:
                return f"/sys/class/hwmon/{entry}"
        except OSError:
            continue
    return None


def cpu_times():
    fields = [int(x) for x in read("/proc/stat").splitlines()[0].split()[1:]]
    idle = fields[3] + (fields[4] if len(fields) > 4 else 0)
    return sum(fields), idle


def dns_ok(name=os.environ.get("DNS_PROBE_NAME", "example.com"), server="127.0.0.1"):
    """Echte Abfrage an AdGuard (UDP 53); ok, wenn eine Antwort mit mindestens einem Eintrag kommt."""
    import random, socket, struct
    qid = random.randrange(65536)
    query = struct.pack(">HHHHHH", qid, 0x0100, 1, 0, 0, 0)
    query += b"".join(bytes([len(p)]) + p.encode() for p in name.split(".")) + b"\0" + struct.pack(">HH", 1, 1)
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(3)
            sock.sendto(query, (server, 53))
            data = sock.recv(512)
        return "ok" if len(data) >= 12 and struct.unpack(">H", data[:2])[0] == qid and struct.unpack(">H", data[6:8])[0] > 0 else "down"
    except OSError:
        return "down"


def process_running(comm):
    """Läuft ein Prozess mit diesem Namen? (/proc, ohne Rechte und ohne systemd)"""
    try:
        for pid in os.listdir(SYS + "/proc"):
            if pid.isdigit():
                try:
                    if read(f"/proc/{pid}/comm").strip() == comm:
                        return "ok"
                except OSError:
                    continue
        return "down"
    except OSError:
        return "unknown"


def pi_health(state, gatus_ok, services=None):
    now = time.time()
    total, idle = cpu_times()
    prev, state["cpu"] = state.get("cpu"), (total, idle)
    cpu = None
    if prev and total > prev[0]:
        cpu = round(100 * (1 - (idle - prev[1]) / (total - prev[0])), 1)
    mem = {}
    for line in read("/proc/meminfo").splitlines():
        key, value = line.split(":", 1)
        mem[key] = int(value.split()[0]) * 1024
    temp = int(read("/sys/class/thermal/thermal_zone0/temp").strip()) / 1000
    st = os.statvfs(SYS + "/" if SYS else "/")
    sd_total, sd_free = st.f_blocks * st.f_frsize, st.f_bavail * st.f_frsize
    volt = hwmon("rpi_volt")
    power = "unknown"
    if volt:
        alarm = read(f"{volt}/in0_lcrit_alarm").strip() == "1"
        if alarm:
            state["undervoltage_seen"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now))
        power = "undervoltage" if alarm else "ok"
    svc = services if services is not None else {"adguard": dns_ok(), "tailscale": process_running("tailscaled")}
    svc["gatus"] = "ok" if gatus_ok else "down"
    return {"schema": 1, "collected_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
            "host": {"temperature_c": round(temp, 1), "cpu_percent": cpu,
                     "uptime_seconds": int(float(read("/proc/uptime").split()[0])),
                     "memory": {"total_bytes": mem.get("MemTotal"), "available_bytes": mem.get("MemAvailable"),
                                "swap_used_bytes": max(0, mem.get("SwapTotal", 0) - mem.get("SwapFree", 0))}},
            "sd": {"total_bytes": sd_total, "available_bytes": sd_free,
                   "used_percent": round(100 * (1 - sd_free / sd_total), 1) if sd_total else None},
            "power": {"state": power, "undervoltage_seen_at": state.get("undervoltage_seen")},
            "services": svc}


def get(url, timeout=10):
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return resp.read()


def write_atomic(name, data):
    fd, tmp = tempfile.mkstemp(dir=OUT, prefix=f".{name}.")
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, os.path.join(OUT, name))


def fetch_uptimes(statuses):
    result = {}
    for ep in statuses:
        key = ep.get("key")
        try:
            result[key] = float(get(f"{GATUS}/api/v1/endpoints/{urllib.parse.quote(key)}/uptimes/24h", 5).decode().strip())
        except Exception:
            pass
    return result


def once(state):
    statuses = json.loads(get(f"{GATUS}/api/v1/endpoints/statuses?page=1&pageSize={RESULTS}", 20))
    if not isinstance(statuses, list):
        raise ValueError("unerwartete Gatus-Antwort")
    now = time.time()
    if now - state.get("uptime_at", 0) >= UPTIME_EVERY or not state.get("uptimes"):
        state["uptimes"], state["uptime_at"] = fetch_uptimes(statuses), now
    with open(CONFIG, encoding="utf-8") as fh:
        order, kinds = endpoint_order(fh.read())
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now))
    payload = build(statuses, state["uptimes"], order, kinds, stamp)
    write_atomic("status.json", json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode())
    state["gatus_ok_at"] = now


def wyse_health():
    raw = get(WYSE_HEALTH, 8)
    data = json.loads(raw)
    if data.get("schema") != 1 or not isinstance(data.get("host"), dict):
        raise ValueError("ungültige wyse-health.json")
    write_atomic("wyse-health.json", raw)


def main():
    os.makedirs(OUT, exist_ok=True)
    state = {}
    while True:
        started = time.monotonic()
        def pi():
            gatus_ok = time.time() - state.get("gatus_ok_at", 0) < 3 * INTERVAL
            write_atomic("pi-health.json", json.dumps(pi_health(state, gatus_ok), separators=(",", ":")).encode())
        for job in (lambda: once(state), wyse_health, pi):
            try:
                job()
            except Exception as exc:  # Fehler nur melden, alte Datei altert in der Oberfläche aus
                print(f"Fehler: {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
        if "--once" in sys.argv:
            return
        time.sleep(max(1, INTERVAL - (time.monotonic() - started)))


if __name__ == "__main__":
    main()
