/**
 * Removes embedded metadata from previewable images before they are stored
 * (ADR-085). Phone photos carry EXIF GPS coordinates, which would reveal a
 * property's exact location to anyone who can open the photo (OD-36). Pure
 * byte surgery, no image library: pixel data is never decoded or re-encoded.
 *
 * - JPEG: drops APP1 (EXIF/XMP), APP13 (IPTC) and comments. Keeps a minimal
 *   EXIF block holding only the orientation, so phone photos still display
 *   the right way up.
 * - PNG: drops eXIf and text/time chunks.
 * - WebP: drops EXIF and XMP chunks and clears their VP8X flags.
 *
 * Returns null when the file is not well-formed: the caller rejects it
 * rather than store an image whose metadata could not be removed.
 */
export function stripImageMetadata(bytes: Uint8Array, mime: string): Uint8Array | null {
  try {
    if (mime === "image/jpeg") return stripJpeg(bytes);
    if (mime === "image/png") return stripPng(bytes);
    if (mime === "image/webp") return stripWebp(bytes);
    return bytes;
  } catch {
    return null;
  }
}

// ── JPEG ─────────────────────────────────────────────────────────────

const SOI = 0xd8;
const SOS = 0xda;
const EOI = 0xd9;
const APP1 = 0xe1;
const APP13 = 0xed;
const COM = 0xfe;

function readU16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian
    ? bytes[offset] | (bytes[offset + 1] << 8)
    : (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  return littleEndian
    ? (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>>
        0
    : ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
        0;
}

/** EXIF orientation (1-8) from an APP1 payload, if present. */
export function exifOrientation(segment: Uint8Array): number | null {
  // "Exif\0\0" then a TIFF header.
  if (segment.length < 14) return null;
  if (String.fromCharCode(...segment.subarray(0, 4)) !== "Exif") return null;
  const tiff = segment.subarray(6);
  const order = String.fromCharCode(tiff[0], tiff[1]);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const ifd = readU32(tiff, 4, le);
  if (ifd + 2 > tiff.length) return null;
  const count = readU16(tiff, ifd, le);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (readU16(tiff, entry, le) === 0x0112) {
      const value = readU16(tiff, entry + 8, le);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** A minimal APP1 segment with only the orientation tag. */
function orientationSegment(orientation: number): Uint8Array {
  const payload = [
    ...[0x45, 0x78, 0x69, 0x66, 0x00, 0x00], // "Exif\0\0"
    ...[0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08], // big-endian TIFF, IFD0 at 8
    ...[0x00, 0x01], // one entry
    ...[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01], // Orientation, SHORT, count 1
    ...[0x00, orientation, 0x00, 0x00], // value
    ...[0x00, 0x00, 0x00, 0x00], // no next IFD
  ];
  const length = payload.length + 2;
  return Uint8Array.from([0xff, APP1, length >> 8, length & 0xff, ...payload]);
}

function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== SOI) throw new Error("not a JPEG");
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation: number | null = null;
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error("bad marker");
    let marker = bytes[offset + 1];
    // Fill bytes before a marker.
    while (marker === 0xff) {
      offset += 1;
      marker = bytes[offset + 1];
    }
    if (marker === EOI) {
      kept.push(bytes.subarray(offset));
      break;
    }
    if (offset + 4 > bytes.length) throw new Error("truncated");
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) throw new Error("bad length");
    const segment = bytes.subarray(offset, offset + 2 + length);
    if (marker === SOS) {
      // Image data follows: keep everything from here unchanged.
      kept.push(bytes.subarray(offset));
      break;
    }
    if (marker === APP1) {
      orientation ??= exifOrientation(segment.subarray(4));
    } else if (marker !== APP13 && marker !== COM) {
      kept.push(segment);
    }
    offset += 2 + length;
  }
  if (orientation !== null && orientation !== 1) {
    kept.splice(1, 0, orientationSegment(orientation));
  }
  return concat(kept);
}

// ── PNG ──────────────────────────────────────────────────────────────

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripPng(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error("truncated");
    const length = readU32(bytes, offset, false);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new Error("bad length");
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!PNG_DROP.has(type)) kept.push(bytes.subarray(offset, end));
    offset = end;
    if (type === "IEND") break;
  }
  return concat(kept);
}

// ── WebP ─────────────────────────────────────────────────────────────

function stripWebp(bytes: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error("truncated");
    const type = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = readU32(bytes, offset + 4, true);
    const end = offset + 8 + size + (size % 2);
    if (offset + 8 + size > bytes.length) throw new Error("bad length");
    const chunk = bytes.slice(offset, Math.min(end, bytes.length));
    if (type === "VP8X") chunk[8] &= ~(0x08 | 0x04); // EXIF and XMP flags
    if (type !== "EXIF" && type !== "XMP ") kept.push(chunk);
    offset = end;
  }
  const body = concat(kept);
  const header = Uint8Array.from(bytes.subarray(0, 12));
  const riffSize = body.length + 4;
  header[4] = riffSize & 0xff;
  header[5] = (riffSize >> 8) & 0xff;
  header[6] = (riffSize >> 16) & 0xff;
  header[7] = (riffSize >>> 24) & 0xff;
  return concat([header, body]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
