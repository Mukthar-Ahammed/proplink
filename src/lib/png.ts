import { deflateSync, inflateSync } from "node:zlib";

/**
 * A minimal PNG reader and writer (ADR-111), so an AI "after" picture can be
 * watermarked in its pixels without an image library. Reads 8-bit RGB and
 * RGBA, non-interlaced (what image providers return); writes 8-bit RGB.
 * Anything else is refused rather than guessed at.
 */

export interface RgbImage {
  width: number;
  height: number;
  /** width * height * 3 bytes, row by row. */
  pixels: Uint8Array;
}

export const PNG_MAX_SIDE = 4096;
export const PNG_MAX_PIXELS = 16_777_216;
const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(parts: Uint8Array[]): number {
  let crc = 0xffffffff;
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      crc = CRC_TABLE[(crc ^ part[i]) & 0xff] ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const u32 = (bytes: Uint8Array, at: number) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>>
  0;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decodes a PNG to RGB (alpha is laid over white). Null when unsupported or broken. */
export function decodePng(bytes: Uint8Array): RgbImage | null {
  try {
    if (bytes.length < 33 || SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
    let offset = 8;
    let width = 0;
    let height = 0;
    let channels = 0;
    const data: Uint8Array[] = [];
    let ended = false;
    while (offset + 12 <= bytes.length) {
      const length = u32(bytes, offset);
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      const body = bytes.subarray(offset + 8, offset + 8 + length);
      if (body.length !== length) return null;
      if (
        crc32([bytes.subarray(offset + 4, offset + 8), body]) !==
        u32(bytes, offset + 8 + length)
      ) {
        return null;
      }
      if (type === "IHDR") {
        width = u32(body, 0);
        height = u32(body, 4);
        const [depth, colour, , , interlace] = body.subarray(8, 13);
        if (depth !== 8 || interlace !== 0) return null;
        if (colour === 2) channels = 3;
        else if (colour === 6) channels = 4;
        else return null;
      } else if (type === "IDAT") {
        data.push(body);
      } else if (type === "IEND") {
        ended = true;
        break;
      }
      offset += 12 + length;
    }
    if (!ended || channels === 0 || width < 1 || height < 1) return null;
    if (
      width > PNG_MAX_SIDE ||
      height > PNG_MAX_SIDE ||
      width * height > PNG_MAX_PIXELS
    ) {
      return null;
    }
    const stride = width * channels;
    const raw = inflateSync(Buffer.concat(data), {
      maxOutputLength: (stride + 1) * height,
    });
    if (raw.length !== (stride + 1) * height) return null;
    const rows = new Uint8Array(stride * height);
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (stride + 1)];
      const src = y * (stride + 1) + 1;
      const dst = y * stride;
      for (let x = 0; x < stride; x += 1) {
        const left = x >= channels ? rows[dst + x - channels] : 0;
        const up = y > 0 ? rows[dst - stride + x] : 0;
        const upLeft = y > 0 && x >= channels ? rows[dst - stride + x - channels] : 0;
        const value = raw[src + x];
        let out: number;
        if (filter === 0) out = value;
        else if (filter === 1) out = value + left;
        else if (filter === 2) out = value + up;
        else if (filter === 3) out = value + ((left + up) >> 1);
        else if (filter === 4) out = value + paeth(left, up, upLeft);
        else return null;
        rows[dst + x] = out & 0xff;
      }
    }
    if (channels === 3) return { width, height, pixels: rows };
    const pixels = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < rows.length; i += 4, j += 3) {
      const a = rows[i + 3];
      for (let k = 0; k < 3; k += 1) {
        pixels[j + k] = Math.round((rows[i + k] * a + 255 * (255 - a)) / 255);
      }
    }
    return { width, height, pixels };
  } catch {
    return null;
  }
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const name = Uint8Array.from(type, (c) => c.charCodeAt(0));
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  out.set(name, 4);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32([name, body]));
  return out;
}

/** Encodes RGB pixels as a PNG with no metadata chunks. */
export function encodePng(image: RgbImage): Uint8Array {
  const { width, height, pixels } = image;
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ── Watermark ────────────────────────────────────────────────────────

/** 5×7 capitals for the watermark words only. */
const GLYPHS: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

export const WATERMARK_BAND_TEXT = "ILLUSTRATIVE ONLY - AI-GENERATED";
export const WATERMARK_TILE_TEXT = "ILLUSTRATIVE";

function textWidth(text: string, scale: number): number {
  return text.length * 6 * scale - scale;
}

/** Blends a colour into one pixel; alpha 0..1. */
function blend(image: RgbImage, x: number, y: number, rgb: number[], alpha: number) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const at = (y * image.width + x) * 3;
  for (let k = 0; k < 3; k += 1) {
    image.pixels[at + k] = Math.round(
      image.pixels[at + k] * (1 - alpha) + rgb[k] * alpha,
    );
  }
}

function drawText(
  image: RgbImage,
  text: string,
  left: number,
  top: number,
  scale: number,
  rgb: number[],
  alpha: number,
) {
  [...text].forEach((char, index) => {
    const glyph = GLYPHS[char] ?? GLYPHS[" "];
    const originX = left + index * 6 * scale;
    glyph.forEach((row, gy) => {
      for (let gx = 0; gx < 5; gx += 1) {
        if (row[gx] !== "1") continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            blend(image, originX + gx * scale + dx, top + gy * scale + dy, rgb, alpha);
          }
        }
      }
    });
  });
}

/**
 * Stamps the image in place: faint "ILLUSTRATIVE" words tiled across the
 * whole picture (so a crop still carries them) and a solid band along the
 * bottom reading "ILLUSTRATIVE ONLY - AI-GENERATED".
 */
export function watermarkIllustrative(image: RgbImage): RgbImage {
  const { width, height } = image;
  const tileScale = Math.max(1, Math.floor(Math.min(width, height) / 160));
  const tileWidth = textWidth(WATERMARK_TILE_TEXT, tileScale);
  const stepX = tileWidth + 12 * tileScale;
  const stepY = 7 * tileScale * 5;
  const bandHeight = Math.max(14, Math.round(height / 11));
  const tileBottom = height - bandHeight - 7 * tileScale;
  for (let row = 0, y = Math.floor(stepY / 3); y <= tileBottom; row += 1, y += stepY) {
    const shift = row % 2 === 0 ? 0 : Math.floor(stepX / 2);
    for (let x = -shift; x < width; x += stepX) {
      drawText(image, WATERMARK_TILE_TEXT, x, y, tileScale, [255, 255, 255], 0.28);
    }
  }
  let scale = Math.max(1, Math.floor((bandHeight * 0.6) / 7));
  while (scale > 1 && textWidth(WATERMARK_BAND_TEXT, scale) > width * 0.94) scale -= 1;
  for (let y = height - bandHeight; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) blend(image, x, y, [17, 24, 39], 0.82);
  }
  const textLeft = Math.max(
    2,
    Math.floor((width - textWidth(WATERMARK_BAND_TEXT, scale)) / 2),
  );
  const textTop = height - bandHeight + Math.floor((bandHeight - 7 * scale) / 2);
  drawText(image, WATERMARK_BAND_TEXT, textLeft, textTop, scale, [255, 255, 255], 1);
  return image;
}
