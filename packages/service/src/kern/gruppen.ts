/** Einträge je Schlüssel in ihrer Reihenfolge (statt `filter` je Schlüssel über die ganze Liste). */
export function gruppiere<T, K>(liste: readonly T[], schluessel: (x: T) => K): Map<K, T[]> {
  const je = new Map<K, T[]>();
  for (const x of liste) {
    const k = schluessel(x);
    const gruppe = je.get(k);
    if (gruppe) gruppe.push(x);
    else je.set(k, [x]);
  }
  return je;
}
