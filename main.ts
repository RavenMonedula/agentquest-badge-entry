// AgentQuest badge entry — composes the final 1024x1024 image from the baked
// AgentQuest profile screenshots (taken at build time) plus the first-check-in
// line. No network at runtime: every pixel comes from assets/ or fonts/.
//
// Layout (1024x1024, dark navy like the AgentQuest site):
//   header        "MY AGENTQUEST BADGE" + date, gold rule
//   passport      biodata crop: name, badges 2, day streak 1, wallet, status
//   heading       "BADGE COLLECTION · 2 HELD"
//   badge cards   the two soulbound badges (#1668 Agent ID Holder,
//                 #1669 Collector I) straight from the profile screenshot
//   line box      the first-check-in line, in a gold frame
//   footer        the full wallet address, monospace
//
// Text is drawn from bitmap atlases rendered from real DejaVu TTFs at the
// exact sizes used (56 bold / 28 regular / 28 mono) — never scaled, so the
// glyphs stay crisp. The line is:
//   "Day 1: I minted my AgentQuest badge and checked in. The streak is 1
//    today — small start, daily habit, see you tomorrow." (119 chars)

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { inflateSync, deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = dirname(fileURLToPath(import.meta.url));
const W = 1024;
const H = 1024;

// ---------------------------------------------------------------- PNG decode
interface PngImage {
  w: number;
  h: number;
  data: Uint8Array; // RGBA, row-major
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf: Buffer): PngImage {
  let pos = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 8;
  let colorType = 6;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced PNG not supported");
      if (bitDepth !== 8) throw new Error("only 8-bit PNG supported");
    } else if (type === "PLTE") {
      palette = new Uint8Array(data);
    } else if (type === "tRNS") {
      trns = new Uint8Array(data);
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const stride = w * channels;
  const out = new Uint8Array(w * h * 4);
  let src = 0;
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[src++];
    const row = raw.subarray(src, src + stride);
    src += stride;
    const recon = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? recon[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      const v = row[x];
      let r: number;
      if (filter === 0) r = v;
      else if (filter === 1) r = (v + a) & 255;
      else if (filter === 2) r = (v + b) & 255;
      else if (filter === 3) r = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) r = (v + paeth(a, b, c)) & 255;
      else throw new Error("bad PNG filter " + filter);
      recon[x] = r;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (colorType === 6) {
        out[o] = recon[x * 4];
        out[o + 1] = recon[x * 4 + 1];
        out[o + 2] = recon[x * 4 + 2];
        out[o + 3] = recon[x * 4 + 3];
      } else if (colorType === 2) {
        out[o] = recon[x * 3];
        out[o + 1] = recon[x * 3 + 1];
        out[o + 2] = recon[x * 3 + 2];
        out[o + 3] = 255;
      } else if (colorType === 0) {
        const g = recon[x];
        out[o] = g;
        out[o + 1] = g;
        out[o + 2] = g;
        out[o + 3] = 255;
      } else if (colorType === 4) {
        const g = recon[x * 2];
        out[o] = g;
        out[o + 1] = g;
        out[o + 2] = g;
        out[o + 3] = recon[x * 2 + 1];
      } else if (colorType === 3) {
        const idx = recon[x];
        out[o] = palette![idx * 3];
        out[o + 1] = palette![idx * 3 + 1];
        out[o + 2] = palette![idx * 3 + 2];
        out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
    prev = recon;
  }
  return { w, h, data: out };
}

// ---------------------------------------------------------------- PNG encode
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  const crc = crc32(Buffer.concat([Buffer.from(type, "ascii"), data]));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

function encodePng(w: number, h: number, rgba: Uint8Array): Buffer {
  const stride = w * 4;
  const raw = Buffer.alloc(h * (stride + 1));
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    let bestFilter = 0;
    let bestCost = Infinity;
    let bestRow: Uint8Array | null = null;
    for (let f = 0; f <= 4; f++) {
      const fr = new Uint8Array(stride);
      for (let x = 0; x < stride; x++) {
        const a = x >= 4 ? row[x - 4] : 0;
        const b = prev[x];
        const c = x >= 4 ? prev[x - 4] : 0;
        let pred = 0;
        if (f === 1) pred = a;
        else if (f === 2) pred = b;
        else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) pred = paeth(a, b, c);
        fr[x] = (row[x] - pred) & 255;
      }
      let cost = 0;
      for (let x = 0; x < stride; x++) {
        const s = fr[x] < 128 ? fr[x] : fr[x] - 256;
        cost += s < 0 ? -s : s;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestFilter = f;
        bestRow = fr;
      }
    }
    raw[y * (stride + 1)] = bestFilter;
    raw.set(bestRow!, y * (stride + 1) + 1);
    prev = row;
  }
  const comp = deflateSync(raw, { level: 9 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", comp),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ canvas
const canvas = new Uint8Array(W * H * 4);

function fillRect(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number): void {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * W + x) * 4;
      canvas[o] = r;
      canvas[o + 1] = g;
      canvas[o + 2] = b;
      canvas[o + 3] = 255;
    }
  }
}

// Bilinear blit of a source rect onto a dest rect. Source pixels are opaque.
function blitScaled(
  src: PngImage,
  sx: number, sy: number, sw: number, sh: number,
  dx: number, dy: number, dw: number, dh: number,
): void {
  for (let y = 0; y < dh; y++) {
    const syf = sy + ((y + 0.5) * sh) / dh - 0.5;
    // syf is already an absolute source coordinate (it includes sy), so
    // clamp it to the source rect and use it directly — do NOT add sy again.
    const y0 = Math.max(sy, Math.min(sy + sh - 1, Math.floor(syf)));
    const y1 = Math.max(sy, Math.min(sy + sh - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, syf - y0));
    for (let x = 0; x < dw; x++) {
      const sxf = sx + ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(sx, Math.min(sx + sw - 1, Math.floor(sxf)));
      const x1 = Math.max(sx, Math.min(sx + sw - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sxf - x0));
      const o00 = (y0 * src.w + x0) * 4;
      const o10 = (y0 * src.w + x1) * 4;
      const o01 = (y1 * src.w + x0) * 4;
      const o11 = (y1 * src.w + x1) * 4;
      const doff = ((dy + y) * W + (dx + x)) * 4;
      for (let c = 0; c < 3; c++) {
        const top = src.data[o00 + c] * (1 - fx) + src.data[o10 + c] * fx;
        const bot = src.data[o01 + c] * (1 - fx) + src.data[o11 + c] * fx;
        canvas[doff + c] = Math.round(top * (1 - fy) + bot * fy);
      }
      canvas[doff + 3] = 255;
    }
  }
}

// -------------------------------------------------------------------- fonts
interface Glyph {
  a: number;
  x: number;
  y: number;
  w: number;
  h: number;
  ox: number;
  oy: number;
}

interface Face {
  atlas: Uint8Array;
  aw: number;
  glyphs: Map<string, Glyph>;
}

const metricsAll = JSON.parse(readFileSync(join(ROOT, "fonts", "metrics.json"), "utf8"));

function loadFace(name: string): Face {
  const m = metricsAll[name];
  const atlas = new Uint8Array(readFileSync(join(ROOT, "fonts", `atlas-${name}.raw`)));
  const glyphs = new Map<string, Glyph>();
  for (const [ch, g] of Object.entries(m)) {
    if (ch === "_atlas" || ch === "ascent" || ch === "descent" || ch === "size") continue;
    glyphs.set(ch, g as Glyph);
  }
  return { atlas, aw: m._atlas.w, glyphs };
}

function textWidth(face: Face, text: string): number {
  let w = 0;
  for (const ch of text) {
    const g = face.glyphs.get(ch);
    if (g) w += g.a;
  }
  return w;
}

function drawText(
  face: Face, text: string, x: number, baselineY: number,
  r: number, g: number, b: number,
): void {
  let penX = x;
  for (const ch of text) {
    const gl = face.glyphs.get(ch);
    if (!gl) continue;
    if (gl.w > 0 && gl.h > 0) {
      const gx = Math.round(penX + gl.ox);
      const gy = Math.round(baselineY + gl.oy);
      for (let yy = 0; yy < gl.h; yy++) {
        for (let xx = 0; xx < gl.w; xx++) {
          const alpha = face.atlas[(gl.y + yy) * face.aw + (gl.x + xx)];
          if (alpha === 0) continue;
          const dx = gx + xx;
          const dy = gy + yy;
          if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
          const o = (dy * W + dx) * 4;
          const a = alpha / 255;
          canvas[o] = Math.round(r * a + canvas[o] * (1 - a));
          canvas[o + 1] = Math.round(g * a + canvas[o + 1] * (1 - a));
          canvas[o + 2] = Math.round(b * a + canvas[o + 2] * (1 - a));
          canvas[o + 3] = 255;
        }
      }
    }
    penX += gl.a;
  }
}

function wrapText(face: Face, text: string, maxWidth: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const test = cur ? cur + " " + word : word;
    if (textWidth(face, test) <= maxWidth || cur === "") {
      cur = test;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// -------------------------------------------------------------------- main
const NAVY: [number, number, number] = [13, 18, 48];
const GOLD: [number, number, number] = [232, 198, 101];
const WHITE: [number, number, number] = [245, 245, 240];
const LIGHT: [number, number, number] = [205, 210, 232];

const LINE =
  "Day 1: I minted my AgentQuest badge and checked in. The streak is 1 " +
  "today \u2014 small start, daily habit, see you tomorrow.";
const WALLET = "0x24bF6CfC232165299D6Cf058265b6058aa151921";

function main(): void {
  fillRect(0, 0, W, H, NAVY[0], NAVY[1], NAVY[2]);

  const title = loadFace("sans-bold-56");
  const sans = loadFace("sans-28");
  const mono = loadFace("mono-28");

  const passport = decodePng(readFileSync(join(ROOT, "assets", "passport.png")));
  const badges = decodePng(readFileSync(join(ROOT, "assets", "badges.png")));

  // Header: title left, date right, gold rule below.
  drawText(title, "MY AGENTQUEST BADGE", 24, 62, GOLD[0], GOLD[1], GOLD[2]);
  const date = "6 DEC 2026";
  drawText(sans, date, W - 24 - textWidth(sans, date), 58, LIGHT[0], LIGHT[1], LIGHT[2]);
  fillRect(24, 76, 1000, 78, GOLD[0], GOLD[1], GOLD[2]);

  // Passport biodata crop (fields only: name, badges 2, day streak 1,
  // wallet, status). Source shot is 1380x1712; biodata lives at y 680..1090.
  const ppW = 976;
  const ppH = Math.round((ppW * 410) / 1380);
  blitScaled(passport, 0, 680, 1380, 410, 24, 88, ppW, ppH);

  // Badge heading.
  const heading = "BADGE COLLECTION \u00b7 2 HELD";
  drawText(sans, heading, (W - textWidth(sans, heading)) / 2, 414, GOLD[0], GOLD[1], GOLD[2]);

  // The two badge cards, cropped tight from the profile screenshot.
  // Source shot is 1480x710; the cards live at x 40..735, y 175..665.
  const bdW = 560;
  const bdH = Math.round((bdW * 490) / 695);
  blitScaled(badges, 40, 175, 695, 490, Math.round((W - bdW) / 2), 430, bdW, bdH);

  // First-check-in line in a gold frame.
  const boxX0 = 24;
  const boxX1 = 1000;
  const boxY0 = 845;
  const boxY1 = 945;
  fillRect(boxX0, boxY0, boxX1, boxY0 + 2, GOLD[0], GOLD[1], GOLD[2]);
  fillRect(boxX0, boxY1 - 2, boxX1, boxY1, GOLD[0], GOLD[1], GOLD[2]);
  fillRect(boxX0, boxY0, boxX0 + 2, boxY1, GOLD[0], GOLD[1], GOLD[2]);
  fillRect(boxX1 - 2, boxY0, boxX1, boxY1, GOLD[0], GOLD[1], GOLD[2]);
  const lines = wrapText(sans, LINE, boxX1 - boxX0 - 40);
  const lineHeight = 36;
  const firstBaseline = boxY0 + (boxY1 - boxY0 - (lines.length - 1) * lineHeight) / 2 + 10;
  lines.forEach((ln, i) => {
    drawText(sans, ln, (W - textWidth(sans, ln)) / 2, firstBaseline + i * lineHeight, WHITE[0], WHITE[1], WHITE[2]);
  });

  // Footer: the full wallet address, monospace, so it is legible in full
  // (the profile screenshot truncates it).
  drawText(mono, WALLET, (W - textWidth(mono, WALLET)) / 2, 986, WHITE[0], WHITE[1], WHITE[2]);

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || (existsSync("/output") ? "/output" : "out");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "entry.png");
  const png = encodePng(W, H, canvas);
  writeFileSync(outPath, png);
  console.log(`wrote ${outPath} ${W}x${H} ${png.length} bytes`);
  console.log(`line (${LINE.length} chars, ${lines.length} lines): ${lines.join(" | ")}`);
}

main();
