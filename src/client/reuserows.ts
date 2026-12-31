/* Lists are fetched again on every change in the backend, which gives new objects for all their rows. Grid only draws
   the rows again whose object changed, so rows that are still the same must keep their object: with hundreds of
   conversations, drawing all of them again blocks the page for most of a second (see "Keeping the lists fast" in
   doc/ui.md) */

function isSame(a: unknown, b: unknown) {
  return Object.is(a, b) || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
}

function isSameRow(a: object, b: object) {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(key => isSame(a[key as never], b[key as never]));
}

/** `next`, with the objects of `previous` for the rows (by id) that didn't change. If nothing changed at all, also not
    the order, it is `previous` itself: setting it as state then renders nothing */
export function reuseRows<T extends { id: string }>(previous: T[], next: T[]): T[] {
  const byId = new Map(previous.map(row => [row.id, row]));
  const rows = next.map(row => {
    const known = byId.get(row.id);
    return known && isSameRow(known, row) ? known : row;
  });
  return rows.length === previous.length && rows.every((row, idx) => row === previous[idx]) ? previous : rows;
}
