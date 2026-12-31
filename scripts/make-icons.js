'use strict';
// The PWA icons, drawn by the world's own hand.
//
// The tree below is the gate painting's tree — the same shapes in
// the same colors as the `tree()` the entry page paints over the
// door (public/index.html) — set in a small vale of the palette's
// own greens and gold, and rasterized here pixel by pixel so the
// project keeps its rule: no hand-made or stock imagery, all art
// from code. Run: node scripts/make-icons.js — the PNGs land in
// public/icons/ and are committed as static assets.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const lerp = (a, b, f) => Math.round(a + (b - a) * f);

function makeCanvas(size) {
  const px = new Uint8Array(size * size * 4);
  const set = (x, y, [r, g, b], alpha = 1) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = Math.round(px[i] * (1 - alpha) + r * alpha);
    px[i + 1] = Math.round(px[i + 1] * (1 - alpha) + g * alpha);
    px[i + 2] = Math.round(px[i + 2] * (1 - alpha) + b * alpha);
    px[i + 3] = 255;
  };
  return {
    px,
    gradient(top, bottom) {
      const t = hex(top), b = hex(bottom);
      for (let y = 0; y < size; y++) {
        const c = [lerp(t[0], b[0], y / size), lerp(t[1], b[1], y / size), lerp(t[2], b[2], y / size)];
        for (let x = 0; x < size; x++) set(x, y, c);
      }
    },
    circle(cx, cy, r, color, alpha = 1) {
      const c = hex(color);
      const x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r), y0 = Math.floor(cy - r), y1 = Math.ceil(cy + r);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) set(x, y, c, alpha);
      }
    },
    ellipse(cx, cy, rx, ry, color) {
      const c = hex(color);
      const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx), y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) set(x, y, c);
      }
    },
    rect(x0, y0, w, h, color) {
      const c = hex(color);
      for (let y = Math.floor(y0); y < y0 + h; y++) for (let x = Math.floor(x0); x < x0 + w; x++) set(x, y, c);
    },
  };
}

// The gate painting's tree, verbatim in shape and color:
//   trunk #6b4a2a; canopy #2c5a27, then #386e30, then #4c8a3d.
function tree(cv, x, y, s) {
  cv.rect(x - 2 * s, y - 8 * s, 4 * s, 10 * s, '#6b4a2a');
  cv.circle(x, y - 16 * s, 13 * s, '#2c5a27');
  cv.circle(x - 6 * s, y - 20 * s, 8 * s, '#386e30');
  cv.circle(x - 8 * s, y - 23 * s, 4.4 * s, '#4c8a3d');
}

// One vale, drawn at any size. `zoom` pulls the scene toward the
// center (the maskable variant keeps its heart inside the safe zone).
function drawVale(size, zoom = 1) {
  const cv = makeCanvas(size);
  const k = (size / 512) * zoom, cx = size / 2, cy = size / 2;
  const at = (v) => cx + (v - 256) * (size / 512) * zoom; // 512-space coordinate → this canvas
  cv.gradient('#2a4526', '#17251a');
  cv.circle(at(410), at(88), 52 * k, '#fff3c4', 0.28); // the sun's halo
  cv.circle(at(410), at(88), 30 * k, '#fff3c4'); // the sun, as the gate paints it
  cv.ellipse(cx, at(520), 360 * k, 120 * k, '#59853a'); // the hill the tree stands on
  tree(cv, cx, at(400), 9.5 * k);
  return cv.px;
}

// -- a minimal PNG writer (RGBA, no filtering, zlib) ------------------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(px, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(px.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const [file, size, zoom] of [
  ['icon-192.png', 192, 1],
  ['icon-512.png', 512, 1],
  ['icon-maskable-512.png', 512, 0.8],
]) {
  const png = encodePNG(drawVale(size, zoom), size);
  fs.writeFileSync(path.join(outDir, file), png);
  console.log(file, png.length, 'bytes');
}
