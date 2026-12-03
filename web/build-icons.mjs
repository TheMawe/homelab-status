// Baut aus den SVGs die Rasterbilder der Statusseite (Statusseite).
// Aufruf: in einem Ordner mit `npm install @resvg/resvg-js`:
//   NODE_PATH=<ordner>/node_modules node web/build-icons.mjs
// Quellen: favicon.svg (Browser/Logo, groß), favicon-16.svg (16 px, pixelgenau)
// Ergebnis (wird mit ins Repo committet und ausgespielt): favicon.ico (16/32/48), apple-touch-icon.png (180)
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { Resvg } = require("@resvg/resvg-js");
const dir = dirname(fileURLToPath(import.meta.url));
const big = readFileSync(join(dir, "favicon.svg"), "utf8");
const tiny = readFileSync(join(dir, "favicon-16.svg"), "utf8");
// iOS/Android runden selbst ab: volle Fläche ohne eigene Rundung und ohne Rand.
const square = big.replace(/ rx="14"/g, "").replace(/<rect x="0.75"[^>]*\/>/, "");

const png = (svg, size) =>
  new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();

// ICO mit eingebetteten PNGs (von allen aktuellen Browsern unterstützt)
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.data)]);
}

writeFileSync(join(dir, "favicon.ico"), ico([
  { size: 16, data: png(tiny, 16) },
  { size: 32, data: png(big, 32) },
  { size: 48, data: png(big, 48) },
]));
writeFileSync(join(dir, "apple-touch-icon.png"), png(square, 180));
console.log("ok: favicon.ico, apple-touch-icon.png");
