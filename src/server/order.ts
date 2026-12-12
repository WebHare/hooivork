/* The order of the workspaces, and of the conversations of a workspace, in the lists of the UI. Their own order
   (the workspaces last updated first, the conversations newest started first) until you drag them into an order of
   your own: then each has a `position`. One without a position (added since) comes first, in its own order. See
   "Lists" in doc/ui.md */

/** Something you can put in order: a workspace or a conversation */
interface Orderable {
  id: string;
  /** Its place in the order you gave the list: lower first. Not set: not ordered by hand (yet) */
  position?: number;
}

/** The items in the order the list shows them. `defaultOrder` compares two items without a position */
export function getListOrder<T extends Orderable>(items: T[], defaultOrder: (a: T, b: T) => number): T[] {
  const unordered = items.filter(item => item.position === undefined).toSorted(defaultOrder);
  const ordered = items.filter(item => item.position !== undefined).toSorted((a, b) => a.position! - b.position! || defaultOrder(a, b));
  return [...unordered, ...ordered];
}

/** The workspaces last updated first */
export const workspaceDefaultOrder = (a: { updated: string }, b: { updated: string }) => b.updated.localeCompare(a.updated);

/** The conversations newest started first */
export const conversationDefaultOrder = (a: { started: string }, b: { started: string }) => b.started.localeCompare(a.started);

/** Put the items in the order you dragged them into: `ids` are the ones the list showed, in their new order. The ones
    it didn't show (eg. archived ones that are hidden) keep their places between them. Ids that aren't items are
    ignored. Afterwards all items have a position */
export function applyListOrder<T extends Orderable>(items: T[], defaultOrder: (a: T, b: T) => number, ids: string[]) {
  const byId = new Map(items.map(item => [item.id, item]));
  const moved = [...new Set(ids)].map(id => byId.get(id)).filter(item => item !== undefined);
  const movedSet = new Set(moved);
  const current = getListOrder(items, defaultOrder);
  let next = 0;
  const result = current.map(item => movedSet.has(item) ? moved[next++] : item);
  result.forEach((item, idx) => item.position = idx + 1);
}

/** Go back to the list's own order */
export function resetListOrder(items: Orderable[]) {
  for (const item of items)
    delete item.position;
}
