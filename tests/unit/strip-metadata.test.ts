import { describe, expect, it } from "vitest";

import { exifOrientation, stripImageMetadata } from "@/services/uploads/stripMetadata";

const latin1 = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** An EXIF APP1 with orientation and a fake GPS marker string. */
function exifSegment(orientation: number): number[] {
  const tiff = [
    ...ascii("MM"),
    0x00,
    0x2a,
    0,
    0,
    0,
    8,
    0,
    2, // two entries
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    orientation,
    0,
    0, // Orientation
    0x88,
    0x25,
    0,
    4,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0, // GPS IFD pointer
    0,
    0,
    0,
    0,
    ...ascii("GPSLAT51.5LON-0.1"),
  ];
  const payload = [...ascii("Exif"), 0, 0, ...tiff];
  const length = payload.length + 2;
  return [0xff, 0xe1, length >> 8, length & 255, ...payload];
}

function jpeg(orientation = 6): Uint8Array {
  return Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    7,
    ...ascii("JFIF"),
    0, // APP0
    ...exifSegment(orientation),
    0xff,
    0xfe,
    0,
    8,
    ...ascii("secret"), // comment
    0xff,
    0xda,
    0,
    4,
    1,
    2,
    0x11,
    0x22,
    0x33, // SOS + "image data"
    0xff,
    0xd9,
  ]);
}

describe("stripImageMetadata (ADR-085)", () => {
  it("removes EXIF (including GPS) and comments from a JPEG, keeping orientation and pixels", () => {
    const out = stripImageMetadata(jpeg(6), "image/jpeg")!;
    const text = latin1(out);
    expect(text).not.toContain("GPSLAT");
    expect(text).not.toContain("secret");
    expect(text).toContain("JFIF");
    expect(latin1(out)).toContain(
      latin1(Uint8Array.from([0x11, 0x22, 0x33, 0xff, 0xd9])),
    );
    // The minimal EXIF block keeps the orientation only.
    const app1 = out.indexOf(0xe1, 2);
    expect(out[app1 - 1]).toBe(0xff);
    expect(exifOrientation(out.subarray(app1 + 3))).toBe(6);
  });

  it("adds no EXIF block when the photo is already upright", () => {
    const out = stripImageMetadata(jpeg(1), "image/jpeg")!;
    expect(latin1(out)).not.toContain("Exif");
  });

  it("refuses malformed images rather than storing them uncleaned", () => {
    expect(
      stripImageMetadata(
        Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]),
        "image/jpeg",
      ),
    ).toBeNull();
    expect(
      stripImageMetadata(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
        "image/png",
      ),
    ).toBeNull();
  });

  it("drops PNG text and eXIf chunks", () => {
    const chunk = (type: string, data: number[]) => [
      0,
      0,
      0,
      data.length,
      ...ascii(type),
      ...data,
      0,
      0,
      0,
      0,
    ];
    const png = Uint8Array.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
      ...chunk("eXIf", ascii("GPSDATA")),
      ...chunk("tEXt", ascii("where")),
      ...chunk("IDAT", [1, 2, 3]),
      ...chunk("IEND", []),
    ]);
    const text = latin1(stripImageMetadata(png, "image/png")!);
    expect(text).not.toContain("eXIf");
    expect(text).not.toContain("GPSDATA");
    expect(text).not.toContain("tEXt");
    expect(text).toContain("IDAT");
  });

  it("drops WebP EXIF/XMP chunks, clears their flags and fixes the RIFF size", () => {
    const le32 = (n: number) => [
      n & 255,
      (n >> 8) & 255,
      (n >> 16) & 255,
      (n >>> 24) & 255,
    ];
    const chunk = (type: string, data: number[]) => [
      ...ascii(type),
      ...le32(data.length),
      ...data,
      ...(data.length % 2 ? [0] : []),
    ];
    const body = [
      ...ascii("WEBP"),
      ...chunk("VP8X", [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ...chunk("VP8 ", [9, 9, 9, 9]),
      ...chunk("EXIF", ascii("GPSDATA")),
      ...chunk("XMP ", ascii("<x/>")),
    ];
    const webp = Uint8Array.from([...ascii("RIFF"), ...le32(body.length), ...body]);
    const out = stripImageMetadata(webp, "image/webp")!;
    const text = latin1(out);
    expect(text).not.toContain("GPSDATA");
    expect(text).not.toContain("XMP ");
    expect(out[20] & 0x0c).toBe(0); // VP8X flags cleared
    const riff = out[4] | (out[5] << 8) | (out[6] << 16) | (out[7] << 24);
    expect(riff).toBe(out.length - 8);
  });

  it("leaves other types untouched", () => {
    const pdf = new TextEncoder().encode("%PDF-1.7");
    expect(stripImageMetadata(pdf, "application/pdf")).toBe(pdf);
  });
});
