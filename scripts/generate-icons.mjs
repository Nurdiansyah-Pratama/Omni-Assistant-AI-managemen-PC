import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function blendPixel(rgba, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const srcA = clamp(a, 0, 1);
  const dstA = rgba[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
  rgba[idx + 1] = Math.round(
    (g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA,
  );
  rgba[idx + 2] = Math.round(
    (b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA,
  );
  rgba[idx + 3] = Math.round(outA * 255);
}

function sdfRoundRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  return (
    Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) +
    Math.min(Math.max(dx, dy), 0) -
    r
  );
}

function renderOmniIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.4 / size;

  for (let py = 0; py < size; py++) {
    const y = (py + 0.5) / size;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / size;

      // 1. Rounded dark slate badge background
      const bgDist = sdfRoundRect(x, y, 0.5, 0.5, 0.46, 0.46, 0.2);
      if (bgDist < aa) {
        const alpha = clamp(0.5 - bgDist / (2 * aa), 0, 1);
        const grad = y;
        const r = Math.round(15 + (10 - 15) * grad);
        const g = Math.round(23 + (16 - 23) * grad);
        const b = Math.round(42 + (38 - 42) * grad);
        blendPixel(rgba, size, px, py, r, g, b, alpha);

        // Subtle cyan neon border
        const borderAlpha = clamp(1 - Math.abs(bgDist + 0.018) / 0.022, 0, 1);
        blendPixel(rgba, size, px, py, 56, 189, 248, borderAlpha * 0.45 * alpha);
      }

      // 2. Soft cyan radial aura behind robot head
      const auraDist = Math.hypot(x - 0.5, y - 0.52);
      if (auraDist < 0.42) {
        const glow = Math.pow(1 - auraDist / 0.42, 2.2) * 0.45;
        blendPixel(rgba, size, px, py, 34, 211, 238, glow);
      }

      // 3. Antennas (left and right glowing tips + stems)
      const leftTip = Math.hypot(x - 0.25, y - 0.22) - 0.045;
      const rightTip = Math.hypot(x - 0.75, y - 0.22) - 0.045;
      if (leftTip < aa) {
        blendPixel(rgba, size, px, py, 34, 211, 238, clamp(0.5 - leftTip / (2 * aa), 0, 1));
      }
      if (rightTip < aa) {
        blendPixel(rgba, size, px, py, 34, 211, 238, clamp(0.5 - rightTip / (2 * aa), 0, 1));
      }

      // 4. Robot metallic white/silver head helmet
      const headDist = sdfRoundRect(x, y, 0.5, 0.53, 0.31, 0.27, 0.14);
      if (headDist < aa) {
        const a = clamp(0.5 - headDist / (2 * aa), 0, 1);
        const shade = clamp((y - 0.26) / 0.54, 0, 1);
        const r = Math.round(248 - 45 * shade);
        const g = Math.round(250 - 38 * shade);
        const b = Math.round(252 - 26 * shade);
        blendPixel(rgba, size, px, py, r, g, b, a);
      }

      // 5. Forehead cyan diode accent
      const foreDist = sdfRoundRect(x, y, 0.5, 0.33, 0.09, 0.025, 0.015);
      if (foreDist < aa) {
        const a = clamp(0.5 - foreDist / (2 * aa), 0, 1);
        blendPixel(rgba, size, px, py, 56, 189, 248, a);
      }

      // 6. Dark visor screen
      const visorDist = sdfRoundRect(x, y, 0.5, 0.55, 0.23, 0.14, 0.08);
      if (visorDist < aa) {
        const a = clamp(0.5 - visorDist / (2 * aa), 0, 1);
        blendPixel(rgba, size, px, py, 10, 18, 36, a);
      }

      // 7. Glowing cybernetic eyes
      const leftEyeDist = Math.hypot((x - 0.39) / 1.0, (y - 0.55) / 1.15) - 0.052;
      const rightEyeDist = Math.hypot((x - 0.61) / 1.0, (y - 0.55) / 1.15) - 0.052;
      const eyeGlowL = Math.hypot(x - 0.39, y - 0.55);
      const eyeGlowR = Math.hypot(x - 0.61, y - 0.55);
      if (eyeGlowL < 0.12) {
        blendPixel(rgba, size, px, py, 34, 211, 238, Math.pow(1 - eyeGlowL / 0.12, 2) * 0.55);
      }
      if (eyeGlowR < 0.12) {
        blendPixel(rgba, size, px, py, 34, 211, 238, Math.pow(1 - eyeGlowR / 0.12, 2) * 0.55);
      }
      if (leftEyeDist < aa) {
        blendPixel(rgba, size, px, py, 125, 249, 255, clamp(0.5 - leftEyeDist / (2 * aa), 0, 1));
      }
      if (rightEyeDist < aa) {
        blendPixel(rgba, size, px, py, 125, 249, 255, clamp(0.5 - rightEyeDist / (2 * aa), 0, 1));
      }

      // Pupil sparkle glint
      const glintL = Math.hypot(x - 0.375, y - 0.53) - 0.017;
      const glintR = Math.hypot(x - 0.595, y - 0.53) - 0.017;
      if (glintL < aa) {
        blendPixel(rgba, size, px, py, 255, 255, 255, clamp(0.5 - glintL / (2 * aa), 0, 1));
      }
      if (glintR < aa) {
        blendPixel(rgba, size, px, py, 255, 255, 255, clamp(0.5 - glintR / (2 * aa), 0, 1));
      }

      // 8. Cute friendly arc reactor / smile dot
      const coreDist = Math.hypot(x - 0.5, y - 0.855) - 0.042;
      if (coreDist < aa) {
        blendPixel(rgba, size, px, py, 56, 189, 248, clamp(0.5 - coreDist / (2 * aa), 0, 1));
      }
    }
  }

  return encodePng(size, size, rgba);
}

function buildIcoFromPngs(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0; // palette
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

const outDir = path.resolve("build");
fs.mkdirSync(outDir, { recursive: true });

const sizes = [16, 32, 48, 64, 128, 256];
const pngEntries = sizes.map((size) => ({
  size,
  png: renderOmniIcon(size),
}));

fs.writeFileSync(path.join(outDir, "icon.png"), pngEntries[pngEntries.length - 1].png);
fs.writeFileSync(path.join(outDir, "tray-icon.png"), pngEntries[1].png);
fs.writeFileSync(path.join(outDir, "icon.ico"), buildIcoFromPngs(pngEntries));

console.log("Generated build/icon.png, build/tray-icon.png, and build/icon.ico");
