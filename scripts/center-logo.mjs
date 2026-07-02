// One-off: trim the dementIA logo PNG to its visible (alpha) bounds so it sits dead-centre in any
// container — the sidebar, the top bar, and the sign-in navy tile. 8-bit RGBA PNGs only.
// Run: node scripts/center-logo.mjs
import fs from "node:fs";
import zlib from "node:zlib";

const FILES = ["apps/clinic/public/logoIA.png", "apps/screen/public/logoIA.png"];

const paeth = (a, b, c) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
};

function decodeRGBA(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  if (buf[24] !== 8 || buf[25] !== 6) throw new Error(`expected 8-bit RGBA, got depth ${buf[24]} colorType ${buf[25]}`);
  let o = 8; const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.slice(o + 4, o + 8).toString("ascii");
    if (type === "IDAT") idat.push(buf.slice(o + 8, o + 8 + len));
    o += 12 + len;
    if (type === "IEND") break;
  }
  const data = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4, stride = width * 4 + 1, raw = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ft = data[y * stride];
    for (let x = 0; x < width * 4; x++) {
      const val = data[y * stride + 1 + x];
      const a = x >= bpp ? raw[y * width * 4 + x - bpp] : 0;
      const b = y > 0 ? raw[(y - 1) * width * 4 + x] : 0;
      const c = x >= bpp && y > 0 ? raw[(y - 1) * width * 4 + x - bpp] : 0;
      let r;
      if (ft === 0) r = val; else if (ft === 1) r = val + a; else if (ft === 2) r = val + b;
      else if (ft === 3) r = val + ((a + b) >> 1); else if (ft === 4) r = val + paeth(a, b, c);
      else throw new Error("bad filter " + ft);
      raw[y * width * 4 + x] = r & 0xff;
    }
  }
  return { width, height, raw };
}

function encodeRGBA(width, height, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const lines = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    lines[y * (width * 4 + 1)] = 0; // filter: none
    raw.copy(lines, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(lines, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0)),
  ]);
}

function trim(buf) {
  const { width, height, raw } = decodeRGBA(buf);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (raw[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error("image is fully transparent");
  const W = maxX - minX + 1, H = maxY - minY + 1;
  const out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    raw.copy(out, y * W * 4, ((minY + y) * width + minX) * 4, ((minY + y) * width + minX + W) * 4);
  }
  return { src: { width, height }, W, H, png: encodeRGBA(W, H, out) };
}

for (const f of FILES) {
  if (!fs.existsSync(f)) { console.log(`skip ${f} (not found)`); continue; }
  const r = trim(fs.readFileSync(f));
  fs.writeFileSync(f, r.png);
  console.log(`${f}: ${r.src.width}x${r.src.height} -> ${r.W}x${r.H} (trimmed to heart)`);
}
console.log("Done.");
