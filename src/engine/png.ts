const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS = 3;
const CHUNK_BYTES = 1 << 20;
/** Filters are compared on every fourth pixel of a row, which picks the same one nearly always. */
const PROBE = 4 * CHANNELS;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export type PngChunk = { type: string; data: Uint8Array };

function chunk({ type, data }: PngChunk) {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = -1;
  for (let i = 4; i < 8 + data.length; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(8 + data.length, crc ^ -1);
  return out;
}

const signed = (value: number) => value < 128 ? value : 256 - value;

function predict(filter: number, left: number, above: number, corner: number) {
  if (filter === 1) return left;
  if (filter === 2) return above;
  if (filter === 3) return (left + above) >> 1;
  const p = left + above - corner, a = Math.abs(p - left), b = Math.abs(p - above), c = Math.abs(p - corner);
  return a <= b && a <= c ? left : b <= c ? above : corner;
}

/** Writes an opaque 8-bit PNG row by row, so a picture of any size needs only a strip of memory. */
export function createPngWriter(width: number, height: number, extras: PngChunk[]) {
  const line = width * CHANNELS;
  const stream = new CompressionStream("deflate");
  const input = stream.writable.getWriter();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let above = new Uint8Array(line), current = new Uint8Array(line);

  const collected = (async () => {
    const reader = stream.readable.getReader();
    let pieces: Uint8Array[] = [], size = 0;
    const flush = () => {
      const data = new Uint8Array(size);
      let at = 0;
      for (const piece of pieces) {
        data.set(piece, at);
        at += piece.length;
      }
      parts.push(chunk({ type: "IDAT", data }));
      pieces = [];
      size = 0;
    };
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      pieces.push(next.value);
      size += next.value.length;
      if (size >= CHUNK_BYTES) flush();
    }
    if (size) flush();
  })();

  const cost = (filter: number) => {
    let sum = 0;
    for (let i = CHANNELS; i < line; i += PROBE) sum += signed((current[i] - predict(filter, current[i - CHANNELS], above[i], above[i - CHANNELS])) & 255);
    return sum;
  };

  return {
    /** Rows of RGBA pixels, top to bottom. */
    write: async (rgba: Uint8ClampedArray) => {
      const rows = rgba.length / (width * 4);
      const out = new Uint8Array(rows * (line + 1));
      for (let y = 0, s = 0, o = 0; y < rows; y++) {
        for (let i = 0; i < line; i += CHANNELS, s += 4) {
          current[i] = rgba[s];
          current[i + 1] = rgba[s + 1];
          current[i + 2] = rgba[s + 2];
        }
        let filter = 1, best = cost(1);
        for (let other = 2; other <= 4; other++) {
          const sum = cost(other);
          if (sum < best) [filter, best] = [other, sum];
        }
        out[o++] = filter;
        for (let i = 0; i < line; i++) {
          const left = i < CHANNELS ? 0 : current[i - CHANNELS], corner = i < CHANNELS ? 0 : above[i - CHANNELS];
          out[o++] = current[i] - predict(filter, left, above[i], corner);
        }
        [above, current] = [current, above];
      }
      await input.write(out);
    },
    finish: async () => {
      await input.close();
      await collected;
      const header = new Uint8Array(13), view = new DataView(header.buffer);
      view.setUint32(0, width);
      view.setUint32(4, height);
      header.set([8, 2, 0, 0, 0], 8);
      return new Blob([SIGNATURE, chunk({ type: "IHDR", data: header }), ...extras.map(chunk), ...parts, chunk({ type: "IEND", data: new Uint8Array(0) })], { type: "image/png" });
    }
  };
}

const COLOUR_CHUNKS = ["cICP", "iCCP", "sRGB", "gAMA", "cHRM"];

/** The colour description the browser itself writes for a canvas of this colour space. */
export async function colourChunks(colorSpace: PredefinedColorSpace): Promise<PngChunk[]> {
  if (colorSpace === "srgb") return [{ type: "sRGB", data: new Uint8Array(1) }];
  const canvas = new OffscreenCanvas(1, 1);
  canvas.getContext("2d", { colorSpace })?.fillRect(0, 0, 1, 1);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  const view = new DataView(bytes.buffer), found: PngChunk[] = [];
  for (let at = SIGNATURE.length; at < bytes.length;) {
    const length = view.getUint32(at), type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (COLOUR_CHUNKS.includes(type)) found.push({ type, data: bytes.slice(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return found;
}
