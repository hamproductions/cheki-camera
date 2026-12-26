const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];
const HEAD_BYTES = 1 << 20;
const TAG = { exif: 0x8769, taken: 0x9003, offset: 0x9011 };

export type Taken = { date: string; offset: string | null };

function find(bytes: Uint8Array, pattern: number[]) {
  for (let i = bytes.indexOf(pattern[0]); i >= 0; i = bytes.indexOf(pattern[0], i + 1)) {
    if (pattern.every((value, k) => bytes[i + k] === value)) return i;
  }
  return -1;
}

const head = async (photo: Blob) => new Uint8Array(await photo.slice(0, HEAD_BYTES).arrayBuffer());

function readTaken(bytes: Uint8Array): Taken | null {
  const at = find(bytes, EXIF);
  if (at < 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + at + EXIF.length);
  const little = view.getUint16(0) === 0x4949;
  const entry = (start: number, tag: number) => {
    for (let i = 0, count = view.getUint16(start, little); i < count; i++) {
      const o = start + 2 + i * 12;
      if (view.getUint16(o, little) === tag) return { count: view.getUint32(o + 4, little), value: view.getUint32(o + 8, little) };
    }
    return null;
  };
  const text = (found: ReturnType<typeof entry>) => found && Array.from({ length: found.count - 1 }, (_, i) => String.fromCharCode(view.getUint8(found.value + i))).join("");
  const block = entry(view.getUint32(4, little), TAG.exif);
  const date = block && text(entry(block.value, TAG.taken));
  if (!date || !/^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d$/.test(date) || date.startsWith("0000")) return null;
  const offset = text(entry(block.value, TAG.offset));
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
    const found = readTaken(await head(original));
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

/** Adds the capture date and, when known, the print's real resolution to a JPEG. Nothing else is copied from the original, so no location. */
export async function withDetails(jpeg: Blob, { date, offset }: Taken, dpi: number | null) {
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return jpeg;
  type Field = [tag: number, type: 2 | 3 | 4 | 5, value: string | number];
  const resolution: Field[] = dpi ? [[0x011a, 5, Math.round(dpi)], [0x011b, 5, Math.round(dpi)], [0x0128, 3, 2]] : [];
  const first: Field[] = [[0x0112, 3, 1], ...resolution, [0x0132, 2, date], [TAG.exif, 4, 0]];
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
  const length = 2 + EXIF.length + tiff.byteLength;
  const jfif = bytes[2] === 0xff && bytes[3] === 0xe0 ? 2 + 2 + (bytes[4] << 8 | bytes[5]) : 2;
  return new Blob([bytes.subarray(0, 2), new Uint8Array([0xff, 0xe1, length >> 8, length & 255, ...EXIF]), tiff.buffer, bytes.subarray(jfif)], { type: jpeg.type });
}
