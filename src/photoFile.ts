const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];
const HEAD_BYTES = 1 << 20;
const TAG = { orientation: 0x0112, exif: 0x8769, taken: 0x9003, offset: 0x9011 };

export type Taken = { date: string; offset: string | null };

function find(bytes: Uint8Array, pattern: number[]) {
  for (let i = bytes.indexOf(pattern[0]); i >= 0; i = bytes.indexOf(pattern[0], i + 1)) {
    if (pattern.every((value, k) => bytes[i + k] === value)) return i;
  }
  return -1;
}

const head = async (photo: Blob) => new Uint8Array(await photo.slice(0, HEAD_BYTES).arrayBuffer());

/** Reads tags of a TIFF block, which is also what EXIF is. */
function tiffAt(bytes: Uint8Array, start: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + start);
  const little = view.getUint16(0) === 0x4949;
  const entry = (block: number, tag: number) => {
    for (let i = 0, count = view.getUint16(block, little); i < count; i++) {
      const o = block + 2 + i * 12;
      if (view.getUint16(o, little) === tag) return { count: view.getUint32(o + 4, little), value: view.getUint32(o + 8, little), short: view.getUint16(o + 8, little) };
    }
    return null;
  };
  const text = (found: ReturnType<typeof entry>) => found && Array.from({ length: found.count - 1 }, (_, i) => String.fromCharCode(view.getUint8(found.value + i))).join("");
  return { first: view.getUint32(4, little), entry, text };
}

function readTaken(bytes: Uint8Array, start: number): Taken | null {
  const { first, entry, text } = tiffAt(bytes, start);
  const block = entry(first, TAG.exif)?.value ?? first;
  const date = text(entry(block, TAG.taken));
  if (!date || !/^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d$/.test(date) || date.startsWith("0000")) return null;
  const offset = text(entry(block, TAG.offset));
  return { date, offset: offset && /^[+-]\d\d:\d\d$/.test(offset) ? offset : null };
}

const two = (value: number) => String(value).padStart(2, "0");

function localTime(ms: number): Taken {
  const d = new Date(ms), minutes = -d.getTimezoneOffset();
  return {
    date: `${d.getFullYear()}:${two(d.getMonth() + 1)}:${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`,
    offset: `${minutes < 0 ? "-" : "+"}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`
  };
}

/** When the picture was taken: from the photo itself, else the imported file's date, else when it was added. */
export async function takenAt(original: Blob, added: number): Promise<Taken> {
  try {
    const bytes = await head(original), at = find(bytes, EXIF);
    const found = at >= 0 && readTaken(bytes, at + EXIF.length);
    if (found) return found;
  } catch (error) {
    console.warn("Could not read the photo's date", error);
  }
  return localTime(original instanceof File ? original.lastModified : added);
}

const DISPLAY_P3 = Array.from("Display P3", (letter) => letter.charCodeAt(0));

/** Phones that record wide colour attach the Display P3 profile, whose name is stored as plain or as 16-bit text. */
export async function colorSpaceOf(original: Blob): Promise<PredefinedColorSpace> {
  const bytes = await head(original);
  return find(bytes, DISPLAY_P3) >= 0 || find(bytes, DISPLAY_P3.flatMap((code) => [0, code]).slice(1)) >= 0 ? "display-p3" : "srgb";
}

/** EXIF with the capture date and, when known, the print's real resolution. Nothing else is copied from the original, so no location. */
export function exifOf({ date, offset }: Taken, dpi: number | null, orientation = 1) {
  type Field = [tag: number, type: 2 | 3 | 4 | 5, value: string | number];
  const resolution: Field[] = dpi ? [[0x011a, 5, Math.round(dpi)], [0x011b, 5, Math.round(dpi)], [0x0128, 3, 2]] : [];
  const first: Field[] = [[TAG.orientation, 3, orientation], ...resolution, [0x0132, 2, date], [TAG.exif, 4, 0]];
  const second: Field[] = [[TAG.taken, 2, date], [0x9004, 2, date], ...(offset ? [[0x9010, 2, offset], [TAG.offset, 2, offset]] as Field[] : [])];
  const table = (fields: Field[]) => 2 + fields.length * 12 + 4;
  const extra = (fields: Field[]) => fields.reduce((sum, [, type, value]) => sum + (type === 5 ? 8 : type === 2 ? String(value).length + 1 + (String(value).length + 1) % 2 : 0), 0);
  const secondAt = 8 + table(first) + extra(first);
  const tiff = new DataView(new ArrayBuffer(secondAt + table(second) + extra(second)));
  tiff.setUint32(0, 0x4d4d002a);
  tiff.setUint32(4, 8);
  const write = (fields: Field[], start: number) => {
    let data = start + table(fields);
    tiff.setUint16(start, fields.length);
    fields.forEach(([tag, type, value], i) => {
      const o = start + 2 + i * 12;
      tiff.setUint16(o, tag);
      tiff.setUint16(o + 2, type);
      tiff.setUint32(o + 4, type === 2 ? String(value).length + 1 : 1);
      if (type === 3) return tiff.setUint16(o + 8, Number(value));
      if (type === 4) return tiff.setUint32(o + 8, secondAt);
      tiff.setUint32(o + 8, data);
      if (type === 5) {
        tiff.setUint32(data, Number(value));
        tiff.setUint32(data + 4, 1);
        data += 8;
        return;
      }
      const letters = String(value);
      for (let k = 0; k < letters.length; k++) tiff.setUint8(data + k, letters.charCodeAt(k));
      data += letters.length + 1 + (letters.length + 1) % 2;
    });
  };
  write(first, 8);
  write(second, secondAt);
  return new Uint8Array(tiff.buffer);
}

export async function withExif(jpeg: Blob, exif: Uint8Array): Promise<Blob> {
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return jpeg;
  const length = 2 + EXIF.length + exif.length;
  const rest = bytes[2] === 0xff && bytes[3] === 0xe0 ? 4 + (bytes[4] << 8 | bytes[5]) : 2;
  return new Blob([bytes.subarray(0, 2), new Uint8Array([0xff, 0xe1, length >> 8, length & 255, ...EXIF]), exif as Uint8Array<ArrayBuffer>, bytes.subarray(rest)], { type: jpeg.type });
}

const RAW = /\.(arw|cr2|cr3|crw|dng|nef|nrw|orf|pef|raf|rw2|srw)$/i;
const JPEG_START = [0xff, 0xd8, 0xff];

/** Size and end of the JPEG that starts here, or null when these bytes only look like one. */
function jpegAt(bytes: Uint8Array, start: number) {
  let pixels = 0;
  for (let at = start + 2; at + 1 < bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    if (marker === 0xd9) return pixels ? { pixels, start, end: at + 2 } : null;
    if (marker < 0xc0 || marker === 0xff) return null;
    if (marker >= 0xc0 && marker <= 0xc2) pixels = (bytes[at + 5] << 8 | bytes[at + 6]) * (bytes[at + 7] << 8 | bytes[at + 8]);
    /** Lossless and other rare kinds hold sensor data that no browser opens. */
    else if (marker > 0xc2 && marker < 0xd0 && ![0xc4, 0xc8, 0xcc].includes(marker)) return null;
    at += 2 + (bytes[at + 2] << 8 | bytes[at + 3]);
    if (marker !== 0xda) continue;
    while (at < bytes.length && (bytes[at] !== 0xff || bytes[at + 1] === 0 || bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7)) at++;
  }
  return null;
}

const SMALL_PIXELS = 6e6;

/** A RAW file as the picture the camera developed and stored inside it. Any other file comes back unchanged. */
export async function openRaw(file: Blob, onSmall: () => void = () => {}): Promise<Blob> {
  if (!(file instanceof File) || !RAW.test(file.name)) return file;
  const bytes = new Uint8Array(await file.arrayBuffer());
  let best: ReturnType<typeof jpegAt> = null;
  for (let at = bytes.indexOf(0xff); at >= 0; at = bytes.indexOf(0xff, at + 1)) {
    if (bytes[at + 1] !== JPEG_START[1] || bytes[at + 2] !== JPEG_START[2]) continue;
    const found = jpegAt(bytes, at);
    if (!found) continue;
    if (!best || found.pixels > best.pixels) best = found;
    at = found.end - 1;
  }
  if (!best) throw new Error("This RAW file has no picture inside that a browser can open.");
  if (best.pixels < SMALL_PIXELS) onSmall();
  const jpeg = new Blob([bytes.subarray(best.start, best.end)], { type: "image/jpeg" });
  const own = find(bytes.subarray(best.start, Math.min(best.end, best.start + HEAD_BYTES)), EXIF) >= 0;
  /** Canon keeps the picture's tags and its capture data in two separate blocks. */
  const canon = (name: string) => find(bytes.subarray(0, HEAD_BYTES), Array.from(name, (letter) => letter.charCodeAt(0))) + 4;
  const plain = bytes[0] === bytes[1] && (bytes[0] === 0x49 || bytes[0] === 0x4d);
  const tiff = plain ? 0 : canon("CMT1") > 3 ? canon("CMT1") : -1;
  if (own || tiff < 0) return new File([jpeg], file.name, { type: jpeg.type, lastModified: file.lastModified });
  const { first, entry } = tiffAt(bytes, tiff);
  const taken = readTaken(bytes, plain ? tiff : canon("CMT2")) ?? localTime(file.lastModified);
  return new File([await withExif(jpeg, exifOf(taken, null, entry(first, TAG.orientation)?.short ?? 1))], file.name, { type: jpeg.type, lastModified: file.lastModified });
}
