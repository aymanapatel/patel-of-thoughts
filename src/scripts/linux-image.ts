// Terminal image renderer for the /me embedded Alpine Linux OS.
// Provides:
//  1. HD Inline Image Protocol (OSC 1337) renderer — full-resolution Retina images
//     with smooth anti-aliased circular crop & accent ring inside xterm.js
//  2. Retro 24-bit true-color half-block (▀), colored ASCII, and DEC SIXEL encoders
//  3. Host-assisted browser canvas decoder (PNG/JPEG/WebP/GIF) for instant boot
//  4. Standalone Bun TypeScript source mounted inside Alpine at /opt/ayman/img-render.ts
//     (decodes & encodes real PNGs via node:zlib natively under real Bun aarch64)

export type RenderMode = 'iip' | 'half' | 'ascii' | 'sixel';
export type Rgb = readonly [number, number, number];

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export interface RenderOptions {
  /** Target width in terminal columns (default 24). */
  width?: number;
  /** Target height in terminal rows (derived from aspect ratio if omitted). */
  height?: number;
  /** Apply circular avatar crop with soft anti-aliased edge + accent ring. */
  circle?: boolean;
  /** Background RGB for alpha/circle compositing (default #0d1e38). */
  bg?: Rgb;
  /** Circular border ring RGB (default #83aaff; null disables ring). */
  ring?: Rgb | null;
  /** Output protocol: HD inline image (default), ANSI half-blocks, ASCII, or SIXEL. */
  mode?: RenderMode;
  /** Optional OSC 1337 slot ID so TUI can cleanly replace/clear an image in place. */
  id?: string;
}

export const DEFAULT_BG: Rgb = [13, 30, 56]; // --color-terminal-bg (#0d1e38)
export const DEFAULT_RING: Rgb = [131, 170, 255]; // --color-terminal-accent (#83aaff)
// JetBrains Mono at 13px with lineHeight 1.25 is ~7.8px wide x 16.5px tall (~2.12:1).
const CELL_ASPECT = 2.12;

export function parseHexRgb(hex: string, fallback: Rgb): Rgb {
  const clean = hex.replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }
  return fallback;
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

/**
 * Area-average downsample + optional circular mask for ANSI half-block / ASCII / SIXEL.
 * `pixelAspectY` corrects for non-square terminal half-cells so circles stay round.
 */
function samplePixels(
  img: RgbaImage,
  outW: number,
  outH: number,
  circle: boolean,
  bg: Rgb,
  ring: Rgb | null,
  pixelAspectY = 1,
): Uint8Array {
  const dst = new Uint8Array(outW * outH * 3);
  const scaleX = img.width / outW;
  const scaleY = img.height / outH;
  const cx = (outW - 1) / 2;
  const cy = (outH - 1) / 2;
  const effH = outH * pixelAspectY;
  const outerR = Math.min(outW, effH) / 2 - 0.15;
  const innerR =
    outerR - (ring ? Math.max(0.85, Math.min(outW, effH) * 0.05) : 0);

  for (let y = 0; y < outH; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(
      sy0 + 1,
      Math.min(img.height, Math.ceil((y + 1) * scaleY)),
    );

    for (let x = 0; x < outW; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(
        sx0 + 1,
        Math.min(img.width, Math.ceil((x + 1) * scaleX)),
      );

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const rowOff = sy * img.width * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          const i = rowOff + sx * 4;
          rSum += img.data[i];
          gSum += img.data[i + 1];
          bSum += img.data[i + 2];
          aSum += img.data[i + 3];
          count++;
        }
      }

      const alpha = count > 0 ? aSum / (count * 255) : 0;
      let r = count > 0 ? (rSum / count) * alpha + bg[0] * (1 - alpha) : bg[0];
      let g = count > 0 ? (gSum / count) * alpha + bg[1] * (1 - alpha) : bg[1];
      let b = count > 0 ? (bSum / count) * alpha + bg[2] * (1 - alpha) : bg[2];

      if (circle) {
        const dx = x - cx;
        const dy = (y - cy) * pixelAspectY;
        const dist = Math.hypot(dx, dy);
        if (dist >= outerR + 0.5) {
          r = bg[0];
          g = bg[1];
          b = bg[2];
        } else if (ring && dist >= innerR) {
          const edge = Math.max(0, Math.min(1, outerR + 0.5 - dist));
          const innerBlend = Math.max(0, Math.min(1, dist - innerR));
          const mixR = r * (1 - innerBlend) + ring[0] * innerBlend;
          const mixG = g * (1 - innerBlend) + ring[1] * innerBlend;
          const mixB = b * (1 - innerBlend) + ring[2] * innerBlend;
          r = mixR * edge + bg[0] * (1 - edge);
          g = mixG * edge + bg[1] * (1 - edge);
          b = mixB * edge + bg[2] * (1 - edge);
        } else if (dist > outerR - 0.5) {
          const edge = Math.max(0, Math.min(1, outerR + 0.5 - dist));
          r = r * edge + bg[0] * (1 - edge);
          g = g * edge + bg[1] * (1 - edge);
          b = b * edge + bg[2] * (1 - edge);
        }
      }

      const outIdx = (y * outW + x) * 3;
      dst[outIdx] = clampByte(r);
      dst[outIdx + 1] = clampByte(g);
      dst[outIdx + 2] = clampByte(b);
    }
  }
  return dst;
}

/**
 * Encodes an RGBA image into terminal lines using 24-bit ANSI half-blocks (`▀`),
 * colored ASCII, or DEC SIXEL.
 */
export function renderRgbaToLines(
  img: RgbaImage,
  opts: RenderOptions = {},
): string[] {
  const mode = opts.mode ?? 'half';
  const bg = opts.bg ?? DEFAULT_BG;
  const ring = opts.ring === undefined ? DEFAULT_RING : opts.ring;
  const circle = Boolean(opts.circle);

  if (mode === 'sixel') {
    const pxW = Math.max(16, Math.min(320, (opts.width ?? 24) * 8));
    const pxH = opts.height
      ? Math.max(12, Math.min(320, opts.height * 16))
      : Math.max(12, Math.round((pxW * img.height) / img.width));
    const rgb = samplePixels(img, pxW, pxH, circle, bg, ring, 1);
    return [encodeSixel(rgb, pxW, pxH)];
  }

  const cols = Math.max(4, Math.min(160, Math.round(opts.width ?? 24)));
  if (mode === 'ascii') {
    const rows = opts.height
      ? Math.max(2, Math.round(opts.height))
      : Math.max(
          2,
          Math.round((cols * img.height) / (img.width * CELL_ASPECT)),
        );
    const rgb = samplePixels(img, cols, rows, circle, bg, ring, CELL_ASPECT);
    const ramp = ' .:-=+*#%@';
    const lines: string[] = [];
    for (let y = 0; y < rows; y++) {
      let line = '';
      for (let x = 0; x < cols; x++) {
        const i = (y * cols + x) * 3;
        const r = rgb[i];
        const g = rgb[i + 1];
        const b = rgb[i + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const ch =
          ramp[
            Math.min(ramp.length - 1, Math.floor((lum / 255) * ramp.length))
          ];
        line += `\x1b[38;2;${r};${g};${b}m${ch}`;
      }
      lines.push(`${line}\x1b[0m`);
    }
    return lines;
  }

  // Half-block true-color (`▀`): 1 column = 1px wide, 1 row = 2px tall.
  const targetRows = opts.height
    ? Math.max(2, Math.round(opts.height))
    : Math.max(2, Math.round((cols * img.height) / (img.width * CELL_ASPECT)));
  const pxH = targetRows * 2;
  const rgb = samplePixels(img, cols, pxH, circle, bg, ring, CELL_ASPECT / 2);

  const lines: string[] = [];
  for (let row = 0; row < targetRows; row++) {
    const topY = row * 2;
    const botY = topY + 1;
    let line = '';
    let prevFg = '';
    let prevBg = '';

    for (let x = 0; x < cols; x++) {
      const ti = (topY * cols + x) * 3;
      const bi = (botY * cols + x) * 3;
      const fg = `${rgb[ti]};${rgb[ti + 1]};${rgb[ti + 2]}`;
      const bk = `${rgb[bi]};${rgb[bi + 1]};${rgb[bi + 2]}`;

      if (fg !== prevFg && bk !== prevBg) {
        line += `\x1b[38;2;${fg};48;2;${bk}m▀`;
      } else if (fg !== prevFg) {
        line += `\x1b[38;2;${fg}m▀`;
      } else if (bk !== prevBg) {
        line += `\x1b[48;2;${bk}m▀`;
      } else {
        line += '▀';
      }
      prevFg = fg;
      prevBg = bk;
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines;
}

function encodeSixel(rgb: Uint8Array, width: number, height: number): string {
  const levels = [0, 33, 67, 100];
  let out = `\x1bP0;1;0q"1;1;${width};${height}`;
  for (let r = 0; r < 4; r++) {
    for (let g = 0; g < 4; g++) {
      for (let b = 0; b < 4; b++) {
        const idx = r * 16 + g * 4 + b;
        out += `#${idx};2;${levels[r]};${levels[g]};${levels[b]}`;
      }
    }
  }

  const quant = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = Math.min(3, rgb[i * 3] >> 6);
    const g = Math.min(3, rgb[i * 3 + 1] >> 6);
    const b = Math.min(3, rgb[i * 3 + 2] >> 6);
    quant[i] = r * 16 + g * 4 + b;
  }

  for (let band = 0; band < height; band += 6) {
    const used = new Set<number>();
    const maxY = Math.min(height, band + 6);
    for (let y = band; y < maxY; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) used.add(quant[rowOff + x]);
    }
    let first = true;
    for (const color of used) {
      if (!first) out += '$';
      first = false;
      out += `#${color}`;
      let runChar = -1;
      let runLen = 0;
      const flushRun = () => {
        if (runLen <= 0) return;
        const ch = String.fromCharCode(63 + runChar);
        out += runLen > 3 ? `!${runLen}${ch}` : ch.repeat(runLen);
        runLen = 0;
      };
      for (let x = 0; x < width; x++) {
        let bits = 0;
        for (let dy = 0; dy < 6 && band + dy < height; dy++) {
          if (quant[(band + dy) * width + x] === color) bits |= 1 << dy;
        }
        if (bits === runChar) {
          runLen++;
        } else {
          flushRun();
          runChar = bits;
          runLen = 1;
        }
      }
      flushRun();
    }
    if (band + 6 < height) out += '-';
  }
  out += '\x1b\\';
  return out;
}

// ── Host-assisted Retina HD OSC 1337 encoder + browser decoder ────────────

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

const iipHostCache = new Map<string, string>();

/**
 * Renders a crisp high-DPI PNG (with optional circular avatar crop + glowing
 * accent border) and formats it as a standard iTerm2 OSC 1337 escape sequence.
 */
export async function renderRgbaToIipOnHost(
  img: RgbaImage,
  opts: RenderOptions = {},
): Promise<{ seq: string; widthCols: number; heightRows: number }> {
  const widthCols = Math.max(4, Math.min(160, Math.round(opts.width ?? 22)));
  const heightRows = opts.height
    ? Math.max(2, Math.round(opts.height))
    : Math.max(
        2,
        Math.round((widthCols * img.height) / (img.width * CELL_ASPECT)),
      );
  const circle = Boolean(opts.circle);
  const ring = opts.ring === undefined ? DEFAULT_RING : opts.ring;
  const idPart = opts.id ? `;id=${opts.id}` : '';
  const cacheKey = `${img.width}x${img.height}:${circle}:${ring ? ring.join(',') : 'none'}`;

  let b64 = iipHostCache.get(cacheKey);
  if (!b64) {
    const outW = circle
      ? Math.min(320, Math.max(img.width, 256))
      : Math.min(480, img.width);
    const outH = circle
      ? outW
      : Math.max(1, Math.round((outW * img.height) / img.width));

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = img.width;
    srcCanvas.height = img.height;
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) throw new Error('Canvas 2D context unavailable');
    const clamped = new Uint8ClampedArray(img.data.length);
    clamped.set(img.data);
    srcCtx.putImageData(new ImageData(clamped, img.width, img.height), 0, 0);

    const dstCanvas = document.createElement('canvas');
    dstCanvas.width = outW;
    dstCanvas.height = outH;
    const ctx = dstCanvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (circle) {
      const pad = ring ? Math.round(outW * 0.055) : 2;
      const radius = outW / 2 - pad;
      const cx = outW / 2;
      const cy = outH / 2;

      if (ring) {
        // Soft outer halo matching the /me hero avatar.
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius + pad * 0.55, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${ring[0]}, ${ring[1]}, ${ring[2]}, 0.14)`;
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2;
      const sy = (img.height - side) / 2;
      ctx.drawImage(
        srcCanvas,
        sx,
        sy,
        side,
        side,
        cx - radius,
        cy - radius,
        radius * 2,
        radius * 2,
      );
      ctx.restore();

      if (ring) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(2, outW * 0.018);
        ctx.strokeStyle = `rgb(${ring[0]}, ${ring[1]}, ${ring[2]})`;
        ctx.stroke();
        ctx.restore();
      }
    } else {
      ctx.drawImage(srcCanvas, 0, 0, outW, outH);
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      dstCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('PNG export failed'))),
        'image/png',
      );
    });
    b64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    iipHostCache.set(cacheKey, b64);
  }

  return {
    seq: `\x1b]1337;File=inline=1;width=${widthCols};height=${heightRows};preserveAspectRatio=1${idPart}:${b64}\x07`,
    widthCols,
    heightRows,
  };
}

const decodedCache = new Map<string, RgbaImage>();

/** Decodes raw image bytes using browser canvas (supports PNG, JPEG, WebP, GIF). */
export async function decodeImageBytesOnHost(
  bytes: Uint8Array,
  cacheKey?: string,
): Promise<RgbaImage> {
  if (cacheKey) {
    const hit = decodedCache.get(cacheKey);
    if (hit) return hit;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy]);
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap;
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    const image: RgbaImage = { width, height, data };
    if (cacheKey) decodedCache.set(cacheKey, image);
    return image;
  } finally {
    bitmap.close();
  }
}

export async function fetchImageBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

// ── Standalone Bun TypeScript image renderer mounted at /opt/ayman/img-render.ts ──

export const BUN_IMAGE_RENDERER_SOURCE = `#!/usr/local/bin/bun
// Standalone HD terminal image renderer for Ayman's embedded Alpine Linux OS.
// Runs natively on Bun (aarch64 musl) with zero external packages.
// Modes:
//   --mode iip   (default) HD OSC 1337 inline PNG (Retina circular crop + ring in Bun!)
//   --mode half  24-bit true-color ANSI half-block (▀) pixels
//   --mode ascii 24-bit colored ASCII density art
//   --mode sixel DEC SIXEL bitmap protocol
import { readFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

type Rgb = readonly [number, number, number];
type Mode = 'iip' | 'half' | 'ascii' | 'sixel';

interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

const DEFAULT_BG: Rgb = [13, 30, 56];
const DEFAULT_RING: Rgb = [131, 170, 255];
const CELL_ASPECT = 2.12;

function parseHexRgb(hex: string, fallback: Rgb): Rgb {
  const clean = hex.replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }
  return fallback;
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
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

function decodePng(buf: Uint8Array): RgbaImage {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];

  let off = 8;
  while (off + 8 <= buf.length) {
    const len = view.getUint32(off, false);
    const type = String.fromCharCode(
      buf[off + 4],
      buf[off + 5],
      buf[off + 6],
      buf[off + 7],
    );
    const start = off + 8;
    const end = start + len;
    if (end > buf.length) break;
    if (type === 'IHDR') {
      width = view.getUint32(start, false);
      height = view.getUint32(start + 4, false);
      bitDepth = buf[start + 8];
      colorType = buf[start + 9];
      interlace = buf[start + 12];
      if (bitDepth !== 8) throw new Error(\`Unsupported PNG bit depth: \${bitDepth}\`);
      if (interlace !== 0) throw new Error('Interlaced PNG is not supported');
    } else if (type === 'PLTE') {
      palette = buf.subarray(start, end);
    } else if (type === 'tRNS') {
      trns = buf.subarray(start, end);
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(start, end));
    } else if (type === 'IEND') {
      break;
    }
    off = end + 4;
  }

  const totalIdat = idatChunks.reduce((sum, c) => sum + c.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.length;
  }
  const raw = inflateSync(compressed);
  const bpp =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[dstRow - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dstRow - stride + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xff;
      recon[dstRow + x] = val;
    }
  }

  const out = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    if (colorType === 6) {
      out[p] = recon[i * 4];
      out[p + 1] = recon[i * 4 + 1];
      out[p + 2] = recon[i * 4 + 2];
      out[p + 3] = recon[i * 4 + 3];
    } else if (colorType === 2) {
      out[p] = recon[i * 3];
      out[p + 1] = recon[i * 3 + 1];
      out[p + 2] = recon[i * 3 + 2];
      out[p + 3] = 255;
    } else if (colorType === 0) {
      const g = recon[i];
      out[p] = g;
      out[p + 1] = g;
      out[p + 2] = g;
      out[p + 3] = 255;
    } else if (colorType === 4) {
      const g = recon[i * 2];
      out[p] = g;
      out[p + 1] = g;
      out[p + 2] = g;
      out[p + 3] = recon[i * 2 + 1];
    } else if (colorType === 3 && palette) {
      const idx = recon[i];
      out[p] = palette[idx * 3] ?? 0;
      out[p + 1] = palette[idx * 3 + 1] ?? 0;
      out[p + 2] = palette[idx * 3 + 2] ?? 0;
      out[p + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, data: out };
}

// Fast IEEE CRC32 + RGBA PNG encoder for HD OSC 1337 output inside Bun.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function encodePng(img: RgbaImage): Uint8Array {
  const { width, height, data } = img;
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = new Uint8Array(deflateSync(raw, { level: 1 }));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = makePngChunk('IHDR', ihdr);
  const c2 = makePngChunk('IDAT', idat);
  const c3 = makePngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function makeCircularAvatarRgba(img: RgbaImage, size: number, ring: Rgb | null): RgbaImage {
  const out = new Uint8Array(size * size * 4);
  const srcSide = Math.min(img.width, img.height);
  const sx0 = (img.width - srcSide) / 2;
  const sy0 = (img.height - srcSide) / 2;
  const pad = ring ? size * 0.055 : 2;
  const radius = size / 2 - pad;
  const ringW = ring ? Math.max(2, size * 0.018) : 0;
  const haloR = radius + pad * 0.55;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const dy = y - cy;
    const srcY = sy0 + ((y - (cy - radius)) / (radius * 2)) * srcSide;
    const iy0 = Math.max(0, Math.min(img.height - 1, Math.floor(srcY)));
    const iy1 = Math.min(img.height - 1, iy0 + 1);
    const fy = Math.max(0, Math.min(1, srcY - iy0));

    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dist = Math.hypot(dx, dy);
      const o = (y * size + x) * 4;

      if (dist > (ring ? haloR + 1 : radius + 1)) continue;

      if (dist <= radius + 0.5) {
        const srcX = sx0 + ((x - (cx - radius)) / (radius * 2)) * srcSide;
        const ix0 = Math.max(0, Math.min(img.width - 1, Math.floor(srcX)));
        const ix1 = Math.min(img.width - 1, ix0 + 1);
        const fx = Math.max(0, Math.min(1, srcX - ix0));

        const i00 = (iy0 * img.width + ix0) * 4;
        const i10 = (iy0 * img.width + ix1) * 4;
        const i01 = (iy1 * img.width + ix0) * 4;
        const i11 = (iy1 * img.width + ix1) * 4;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        let r = img.data[i00] * w00 + img.data[i10] * w10 + img.data[i01] * w01 + img.data[i11] * w11;
        let g = img.data[i00 + 1] * w00 + img.data[i10 + 1] * w10 + img.data[i01 + 1] * w01 + img.data[i11 + 1] * w11;
        let b = img.data[i00 + 2] * w00 + img.data[i10 + 2] * w10 + img.data[i01 + 2] * w01 + img.data[i11 + 2] * w11;
        let a = 255;

        if (ring && dist >= radius - ringW) {
          const blend = Math.max(0, Math.min(1, dist - (radius - ringW)));
          r = r * (1 - blend) + ring[0] * blend;
          g = g * (1 - blend) + ring[1] * blend;
          b = b * (1 - blend) + ring[2] * blend;
        } else if (!ring && dist > radius - 0.5) {
          a = clampByte(255 * Math.max(0, Math.min(1, radius + 0.5 - dist)));
        }
        out[o] = clampByte(r);
        out[o + 1] = clampByte(g);
        out[o + 2] = clampByte(b);
        out[o + 3] = a;
      } else if (ring && dist <= radius + ringW * 0.65) {
        const edge = Math.max(0, Math.min(1, radius + ringW * 0.65 - dist));
        out[o] = ring[0];
        out[o + 1] = ring[1];
        out[o + 2] = ring[2];
        out[o + 3] = clampByte(255 * edge);
      } else if (ring && dist <= haloR) {
        const edge = Math.max(0, Math.min(1, haloR - dist));
        out[o] = ring[0];
        out[o + 1] = ring[1];
        out[o + 2] = ring[2];
        out[o + 3] = clampByte(36 * edge);
      }
    }
  }
  return { width: size, height: size, data: out };
}

function decodePpm(buf: Uint8Array): RgbaImage {
  let i = 2;
  const nextToken = (): string => {
    while (i < buf.length) {
      if (buf[i] === 0x23) {
        while (i < buf.length && buf[i] !== 0x0a) i++;
      } else if (buf[i] <= 0x20) {
        i++;
      } else break;
    }
    const start = i;
    while (i < buf.length && buf[i] > 0x20) i++;
    return new TextDecoder().decode(buf.subarray(start, i));
  };
  const width = Number.parseInt(nextToken(), 10);
  const height = Number.parseInt(nextToken(), 10);
  const maxVal = Number.parseInt(nextToken(), 10);
  if (!width || !height || maxVal > 255) throw new Error('Invalid PPM header');
  i++;
  const out = new Uint8Array(width * height * 4);
  for (let p = 0, s = i; p < out.length && s + 2 < buf.length; p += 4, s += 3) {
    out[p] = buf[s];
    out[p + 1] = buf[s + 1];
    out[p + 2] = buf[s + 2];
    out[p + 3] = 255;
  }
  return { width, height, data: out };
}

function decodeBmp(buf: Uint8Array): RgbaImage {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const height = Math.abs(rawHeight);
  const bpp = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  if ((bpp !== 24 && bpp !== 32) || compression !== 0) {
    throw new Error(\`Unsupported BMP (\${bpp}bpp, comp=\${compression})\`);
  }
  const bytesPerPx = bpp / 8;
  const rowSize = Math.floor((bpp * width + 31) / 32) * 4;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcY = rawHeight > 0 ? height - 1 - y : y;
    const srcRow = pixelOffset + srcY * rowSize;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * bytesPerPx;
      const d = (y * width + x) * 4;
      out[d] = buf[s + 2];
      out[d + 1] = buf[s + 1];
      out[d + 2] = buf[s];
      out[d + 3] = bytesPerPx === 4 ? buf[s + 3] : 255;
    }
  }
  return { width, height, data: out };
}

function isPng(buf: Uint8Array): boolean {
  return buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

function decodeImage(buf: Uint8Array): RgbaImage {
  if (isPng(buf)) return decodePng(buf);
  if (buf.length > 10 && buf[0] === 0x50 && buf[1] === 0x36) return decodePpm(buf);
  if (buf.length > 54 && buf[0] === 0x42 && buf[1] === 0x4d) return decodeBmp(buf);
  throw new Error('Unsupported format (Bun decoder supports PNG, PPM P6, BMP)');
}

function samplePixels(
  img: RgbaImage,
  outW: number,
  outH: number,
  circle: boolean,
  bg: Rgb,
  ring: Rgb | null,
  pixelAspectY = 1,
): Uint8Array {
  const dst = new Uint8Array(outW * outH * 3);
  const scaleX = img.width / outW;
  const scaleY = img.height / outH;
  const cx = (outW - 1) / 2;
  const cy = (outH - 1) / 2;
  const effH = outH * pixelAspectY;
  const outerR = Math.min(outW, effH) / 2 - 0.15;
  const innerR = outerR - (ring ? Math.max(0.85, Math.min(outW, effH) * 0.05) : 0);

  for (let y = 0; y < outH; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(sy0 + 1, Math.min(img.height, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < outW; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(sx0 + 1, Math.min(img.width, Math.ceil((x + 1) * scaleX)));
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const rowOff = sy * img.width * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          const i = rowOff + sx * 4;
          rSum += img.data[i];
          gSum += img.data[i + 1];
          bSum += img.data[i + 2];
          aSum += img.data[i + 3];
          count++;
        }
      }
      const alpha = count > 0 ? aSum / (count * 255) : 0;
      let r = count > 0 ? (rSum / count) * alpha + bg[0] * (1 - alpha) : bg[0];
      let g = count > 0 ? (gSum / count) * alpha + bg[1] * (1 - alpha) : bg[1];
      let b = count > 0 ? (bSum / count) * alpha + bg[2] * (1 - alpha) : bg[2];

      if (circle) {
        const dist = Math.hypot(x - cx, (y - cy) * pixelAspectY);
        if (dist >= outerR + 0.5) {
          r = bg[0];
          g = bg[1];
          b = bg[2];
        } else if (ring && dist >= innerR) {
          const edge = Math.max(0, Math.min(1, outerR + 0.5 - dist));
          const innerBlend = Math.max(0, Math.min(1, dist - innerR));
          r = (r * (1 - innerBlend) + ring[0] * innerBlend) * edge + bg[0] * (1 - edge);
          g = (g * (1 - innerBlend) + ring[1] * innerBlend) * edge + bg[1] * (1 - edge);
          b = (b * (1 - innerBlend) + ring[2] * innerBlend) * edge + bg[2] * (1 - edge);
        } else if (dist > outerR - 0.5) {
          const edge = Math.max(0, Math.min(1, outerR + 0.5 - dist));
          r = r * edge + bg[0] * (1 - edge);
          g = g * edge + bg[1] * (1 - edge);
          b = b * edge + bg[2] * (1 - edge);
        }
      }
      const outIdx = (y * outW + x) * 3;
      dst[outIdx] = clampByte(r);
      dst[outIdx + 1] = clampByte(g);
      dst[outIdx + 2] = clampByte(b);
    }
  }
  return dst;
}

function encodeSixel(rgb: Uint8Array, width: number, height: number): string {
  const levels = [0, 33, 67, 100];
  let out = \`\\x1bP0;1;0q"1;1;\${width};\${height}\`;
  for (let r = 0; r < 4; r++) {
    for (let g = 0; g < 4; g++) {
      for (let b = 0; b < 4; b++) {
        out += \`#\${r * 16 + g * 4 + b};2;\${levels[r]};\${levels[g]};\${levels[b]}\`;
      }
    }
  }
  const quant = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    quant[i] =
      Math.min(3, rgb[i * 3] >> 6) * 16 +
      Math.min(3, rgb[i * 3 + 1] >> 6) * 4 +
      Math.min(3, rgb[i * 3 + 2] >> 6);
  }
  for (let band = 0; band < height; band += 6) {
    const used = new Set<number>();
    const maxY = Math.min(height, band + 6);
    for (let y = band; y < maxY; y++) {
      for (let x = 0; x < width; x++) used.add(quant[y * width + x]);
    }
    let first = true;
    for (const color of used) {
      if (!first) out += '$';
      first = false;
      out += \`#\${color}\`;
      let runChar = -1;
      let runLen = 0;
      const flush = () => {
        if (runLen <= 0) return;
        const ch = String.fromCharCode(63 + runChar);
        out += runLen > 3 ? \`!\${runLen}\${ch}\` : ch.repeat(runLen);
        runLen = 0;
      };
      for (let x = 0; x < width; x++) {
        let bits = 0;
        for (let dy = 0; dy < 6 && band + dy < height; dy++) {
          if (quant[(band + dy) * width + x] === color) bits |= 1 << dy;
        }
        if (bits === runChar) runLen++;
        else {
          flush();
          runChar = bits;
          runLen = 1;
        }
      }
      flush();
    }
    if (band + 6 < height) out += '-';
  }
  return \`\${out}\\x1b\\\\\`;
}

const args = process.argv.slice(2);
let file = '/opt/ayman/avatar.png';
let width = 24;
let height: number | undefined;
let circle = false;
let bg: Rgb = DEFAULT_BG;
let ring: Rgb | null = DEFAULT_RING;
let mode: Mode = 'iip';
let slotId = '';
let noReserve = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-h' || a === '--help') {
    console.log(
      'usage: img [file] [--width N] [--height N] [--circle] [--mode iip|half|ascii|sixel] [--hd|--pixel|--ascii|--sixel] [--bun]',
    );
    process.exit(0);
  } else if (a === '-w' || a === '--width') {
    width = Number.parseInt(args[++i] ?? '24', 10) || 24;
  } else if (a === '--height') {
    height = Number.parseInt(args[++i] ?? '0', 10) || undefined;
  } else if (a === '-c' || a === '--circle') {
    circle = true;
  } else if (a === '--bg') {
    bg = parseHexRgb(args[++i] ?? '', DEFAULT_BG);
  } else if (a === '--ring') {
    const val = args[++i] ?? '';
    ring = val === 'none' ? null : parseHexRgb(val, DEFAULT_RING);
  } else if (a === '--mode' || a === '-m') {
    const val = args[++i];
    if (val === 'iip' || val === 'half' || val === 'ascii' || val === 'sixel') mode = val;
  } else if (a === '--hd' || a === '--iip') {
    mode = 'iip';
  } else if (a === '--pixel' || a === '--half') {
    mode = 'half';
  } else if (a === '--sixel') {
    mode = 'sixel';
  } else if (a === '--ascii') {
    mode = 'ascii';
  } else if (a === '--id') {
    slotId = args[++i] ?? '';
  } else if (a === '--no-reserve') {
    noReserve = true;
  } else if (!a.startsWith('-')) {
    file = a;
  }
}

const rawBytes = new Uint8Array(readFileSync(file));

if (mode === 'iip') {
  let pngBytes: Uint8Array;
  let imgW = 1;
  let imgH = 1;
  if (!circle && isPng(rawBytes)) {
    const dv = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    imgW = dv.getUint32(16, false);
    imgH = dv.getUint32(20, false);
    pngBytes = rawBytes;
  } else {
    const decoded = decodeImage(rawBytes);
    imgW = decoded.width;
    imgH = decoded.height;
    const processed = circle ? makeCircularAvatarRgba(decoded, 220, ring) : decoded;
    pngBytes = encodePng(processed);
  }
  const cols = Math.max(4, Math.min(160, Math.round(width)));
  const rows = height ?? Math.max(2, Math.round((cols * imgH) / (imgW * CELL_ASPECT)));
  const b64 = Buffer.from(pngBytes).toString('base64');
  const idPart = slotId ? \`;id=\${slotId}\` : '';
  const seq = \`\\x1b]1337;File=inline=1;width=\${cols};height=\${rows};preserveAspectRatio=1\${idPart}:\${b64}\\x07\`;
  process.stdout.write(noReserve ? seq : \`\${seq}\${'\\n'.repeat(rows)}\`);
  process.exit(0);
}

const image = decodeImage(rawBytes);
if (mode === 'sixel') {
  const pxW = Math.max(16, Math.min(320, width * 8));
  const pxH = height
    ? Math.max(12, Math.min(320, height * 16))
    : Math.max(12, Math.round((pxW * image.height) / image.width));
  process.stdout.write(\`\${encodeSixel(samplePixels(image, pxW, pxH, circle, bg, ring, 1), pxW, pxH)}\\n\`);
  process.exit(0);
}

const cols = Math.max(4, Math.min(160, Math.round(width)));
const rows = height ?? Math.max(2, Math.round((cols * image.height) / (image.width * CELL_ASPECT)));

if (mode === 'ascii') {
  const rgb = samplePixels(image, cols, rows, circle, bg, ring, CELL_ASPECT);
  const ramp = ' .:-=+*#%@';
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 3;
      const lum = 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
      const ch = ramp[Math.min(ramp.length - 1, Math.floor((lum / 255) * ramp.length))];
      line += \`\\x1b[38;2;\${rgb[i]};\${rgb[i + 1]};\${rgb[i + 2]}m\${ch}\`;
    }
    lines.push(\`\${line}\\x1b[0m\`);
  }
  process.stdout.write(\`\${lines.join('\\n')}\\n\`);
  process.exit(0);
}

const rgb = samplePixels(image, cols, rows * 2, circle, bg, ring, CELL_ASPECT / 2);
const lines: string[] = [];
for (let row = 0; row < rows; row++) {
  const topY = row * 2;
  const botY = topY + 1;
  let line = '';
  let prevFg = '';
  let prevBg = '';
  for (let x = 0; x < cols; x++) {
    const ti = (topY * cols + x) * 3;
    const bi = (botY * cols + x) * 3;
    const fg = \`\${rgb[ti]};\${rgb[ti + 1]};\${rgb[ti + 2]}\`;
    const bk = \`\${rgb[bi]};\${rgb[bi + 1]};\${rgb[bi + 2]}\`;
    if (fg !== prevFg && bk !== prevBg) line += \`\\x1b[38;2;\${fg};48;2;\${bk}m▀\`;
    else if (fg !== prevFg) line += \`\\x1b[38;2;\${fg}m▀\`;
    else if (bk !== prevBg) line += \`\\x1b[48;2;\${bk}m▀\`;
    else line += '▀';
    prevFg = fg;
    prevBg = bk;
  }
  lines.push(\`\${line}\\x1b[0m\`);
}
process.stdout.write(\`\${lines.join('\\n')}\\n\`);
`;
