import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { decodePng, encodePng, watermarkIllustrative, type RgbImage } from "@/lib/png";
import { MockAiProvider } from "@/services/ai/mockAiProvider";

/** ADR-111: the PNG reader/writer and the "illustrative" stamp. */

function solid(width: number, height: number, rgb: number[]): RgbImage {
  const pixels = new Uint8Array(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) pixels.set(rgb, i);
  return { width, height, pixels };
}

/** A hand-built RGBA PNG using every row filter, to test the decoder. */
function rgbaPng(width: number, height: number, alpha: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    out.set(Buffer.from(type, "latin1"), 4);
    out.set(body, 8);
    view.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
    return out;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  // Every pixel is (200, 100, 50, alpha); with filter 1 (Sub) after the first
  // pixel each byte is 0; other filters are fed values that decode the same.
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x += 1) {
      const target = [200, 100, 50, alpha][x % 4];
      const left = x >= 4 ? target : 0;
      const up = y > 0 ? target : 0;
      const upLeft = y > 0 && x >= 4 ? target : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      if (filter === 2) predictor = up;
      if (filter === 3) predictor = (left + up) >> 1;
      if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      raw[y * (stride + 1) + 1 + x] = (target - predictor + 256) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

describe("PNG reader and writer", () => {
  it("round-trips RGB pixels", () => {
    const image = solid(7, 5, [10, 20, 30]);
    image.pixels.set([255, 0, 0], 3 * 9);
    const back = decodePng(encodePng(image));
    expect(back).toEqual(image);
  });

  it("reads RGBA with every row filter and lays alpha over white", () => {
    const opaque = decodePng(rgbaPng(6, 10, 255));
    expect(opaque?.width).toBe(6);
    expect(Array.from(opaque!.pixels.subarray(0, 3))).toEqual([200, 100, 50]);
    expect(Array.from(opaque!.pixels.subarray(-3))).toEqual([200, 100, 50]);
    const clear = decodePng(rgbaPng(2, 2, 0));
    expect(Array.from(clear!.pixels.subarray(0, 3))).toEqual([255, 255, 255]);
  });

  it("refuses what it cannot read safely", () => {
    const good = encodePng(solid(4, 4, [1, 2, 3]));
    const corrupt = Uint8Array.from(good);
    corrupt[40] ^= 0xff; // inside IDAT: the checksum no longer matches
    expect(decodePng(corrupt)).toBeNull();
    expect(decodePng(good.subarray(0, 30))).toBeNull();
    expect(decodePng(Buffer.from("not a png at all, just text"))).toBeNull();
    const sixteenBit = Uint8Array.from(good);
    sixteenBit[24] = 16;
    expect(decodePng(sixteenBit)).toBeNull();
    // Over the size limit.
    expect(decodePng(encodePng(solid(4097, 1, [0, 0, 0])))).toBeNull();
  });
});

describe("watermarkIllustrative", () => {
  it("puts a dark band with white text along the bottom and keeps the size", () => {
    const image = watermarkIllustrative(solid(320, 240, [200, 200, 200]));
    expect(image.width).toBe(320);
    expect(image.height).toBe(240);
    const at = (x: number, y: number) =>
      Array.from(image.pixels.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3));
    // A band pixel with no letter on it is dark.
    expect(at(1, 239)[0]).toBeLessThan(80);
    // The band carries white letter pixels.
    const band = image.pixels.subarray(320 * 3 * 220);
    let white = 0;
    for (let i = 0; i < band.length; i += 3) if (band[i] === 255) white += 1;
    expect(white).toBeGreaterThan(100);
    // The faint tiled words reach the top half too.
    const top = image.pixels.subarray(0, 320 * 3 * 120);
    expect(top.some((v) => v > 200)).toBe(true);
  });

  it("fits a tiny picture without throwing", () => {
    const image = watermarkIllustrative(solid(20, 12, [0, 0, 0]));
    expect(image.pixels.length).toBe(20 * 12 * 3);
  });
});

describe("mock illustrator", () => {
  it("returns a readable PNG that differs with the brief", async () => {
    const mock = new MockAiProvider();
    const photo = encodePng(solid(4, 4, [9, 9, 9]));
    const a = await mock.illustrateRenovation({
      photo,
      photoType: "image/png",
      brief: "new kitchen",
    });
    const b = await mock.illustrateRenovation({
      photo,
      photoType: "image/png",
      brief: "painted front",
    });
    expect(decodePng(a.png)?.width).toBe(640);
    expect(Buffer.compare(Buffer.from(a.png), Buffer.from(b.png))).not.toBe(0);
    expect(a.usage.outputTokens).toBeGreaterThan(0);
  });
});
