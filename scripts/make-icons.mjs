// Generates icons/icon-{16,32,48,128}.png with no dependencies: a blue rounded square with a white target.
// Usage: node scripts/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Shape in a 0..1 coordinate space. Returns 'bg' | 'fg' | null.
function shape(u, v) {
  const r = 0.22;
  const dx = Math.max(r - u, 0, u - (1 - r));
  const dy = Math.max(r - v, 0, v - (1 - r));
  if (dx * dx + dy * dy > r * r) return null;
  const d = Math.hypot(u - 0.5, v - 0.5);
  if (d < 0.11) return 'fg';
  if (d > 0.22 && d < 0.32) return 'fg';
  return 'bg';
}

const BG = [37, 99, 235];
const FG = [255, 255, 255];
const SS = 4;

mkdirSync('icons', { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const data = png(size, (x, y) => {
    let bg = 0;
    let fg = 0;
    for (let i = 0; i < SS; i++) {
      for (let j = 0; j < SS; j++) {
        const s = shape((x + (i + 0.5) / SS) / size, (y + (j + 0.5) / SS) / size);
        if (s === 'bg') bg++;
        else if (s === 'fg') fg++;
      }
    }
    const total = bg + fg;
    if (!total) return [0, 0, 0, 0];
    const mix = (k) => Math.round((BG[k] * bg + FG[k] * fg) / total);
    return [mix(0), mix(1), mix(2), Math.round((255 * total) / (SS * SS))];
  });
  writeFileSync(`icons/icon-${size}.png`, data);
}
console.log('icons written');
