/**
 * Generates the toolbar icons with no image dependencies — a rounded dark tile
 * with a coral "sign" glyph. Run: node scripts/make-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'assets', 'icons');
mkdirSync(OUT, { recursive: true });

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png(size, draw) {
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = draw(x, y);
      const o = (y * size + x) * 4;
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
    }
  }
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const BG = [20, 21, 26];
const CORAL = [239, 113, 79];

for (const size of [16, 32, 48, 128]) {
  const r = size * 0.22;
  const cx = size / 2;
  const data = png(size, (x, y) => {
    // rounded rect mask
    const inX = Math.min(x, size - 1 - x);
    const inY = Math.min(y, size - 1 - y);
    let inside = true;
    if (inX < r && inY < r) inside = (r - inX) ** 2 + (r - inY) ** 2 <= r * r;
    if (!inside) return [0, 0, 0, 0];
    // three ascending bars = a hand / signing glyph
    const bw = size * 0.13;
    const gap = size * 0.07;
    const bars = [
      { x: cx - bw * 1.5 - gap, h: size * 0.34, top: size * 0.42 },
      { x: cx - bw * 0.5, h: size * 0.48, top: size * 0.30 },
      { x: cx + bw * 0.5 + gap, h: size * 0.4, top: size * 0.36 },
    ];
    for (const bar of bars) {
      if (x >= bar.x && x <= bar.x + bw && y >= bar.top && y <= bar.top + bar.h) {
        return [...CORAL, 255];
      }
    }
    return [...BG, 255];
  });
  writeFileSync(join(OUT, `icon${size}.png`), data);
  console.log(`icon${size}.png ${data.length}b`);
}
