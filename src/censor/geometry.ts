const SAME_PLACE = 0.002;

export const sameGeometry = (a: number[], b: number[]) => a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) < SAME_PLACE);
