const checked = new WeakSet<Blob>();
const broken = new WeakSet<Blob>();

export const isBroken = (blob: Blob) => broken.has(blob);

export function probe(blob: Blob, onBroken: () => void) {
  if (checked.has(blob)) return;
  checked.add(blob);
  createImageBitmap(blob).then((bitmap) => bitmap.close(), () => {
    broken.add(blob);
    onBroken();
  });
}
