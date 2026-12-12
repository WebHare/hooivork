/* When the changes in a conversation's Changes tab (the commit list, the changed files, the diff) are fetched again: whenever the
   chat's change key changes (see ChatPane's onChangeKey). The first key a conversation reports after it is selected
   is where it starts, not a change: the changes were just fetched for the selection itself. Without that, selecting
   a conversation fetched them three times (for the selection, for the chat's "" while it has no live state yet, and
   for its first live state) */

export interface ChangeKeys {
  /** The conversation the keys are about */
  convId: string;
  /** The first key it reported, "" while it reported none */
  first: string;
  /** The latest key it reported */
  key: string;
}

export const noChangeKeys: ChangeKeys = { convId: "", first: "", key: "" };

/** The conversation `convId` reported `key` ("" while it has no live state). Returns `state` itself when nothing
    changed, so React skips the render */
export function reportChangeKey(state: ChangeKeys, convId: string, key: string): ChangeKeys {
  if (state.convId !== convId)
    return { convId, first: key, key };
  if (!state.first)
    return key ? { convId, first: key, key } : state;
  return !key || key === state.key ? state : { ...state, key };
}

/** The key for the changes of conversation `convId`: it changes when they must be fetched again */
export function getChangesRefreshKey(state: ChangeKeys, convId: string): string {
  return state.convId === convId && state.key !== state.first ? `${convId}/${state.key}` : convId;
}
