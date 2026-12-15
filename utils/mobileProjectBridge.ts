// Merge rules for saves coming from the embedded Mobile App recorder.
//
// The mobile frame edits only the project's mobile Record & Play subset
// (flows, scripts, folders). On save it returns that whole subset; this
// replaces the previous subset in the project while keeping every other item.

/**
 * Replaces `previous` (the subset the frame was editing) with `incoming`
 * (the frame's saved copy). Items the frame deleted disappear, new items are
 * added, and items outside the subset are kept untouched.
 */
export function replaceMobileSubset<T extends { id: string }>(all: T[], previous: T[], incoming: T[]): T[] {
  const incomingItems = incoming.filter(item => item && typeof item.id === 'string' && item.id.length > 0);
  const replacedIds = new Set([...previous.map(item => item.id), ...incomingItems.map(item => item.id)]);
  const deduped = new Map<string, T>();
  incomingItems.forEach(item => deduped.set(item.id, item));
  return [...all.filter(item => !replacedIds.has(item.id)), ...deduped.values()];
}

/**
 * How long the host waits for a mobile save's Firestore write before
 * confirming it to the frame. The frame gives up after 25 seconds.
 */
export const MOBILE_SAVE_ACK_MS = 12000;

export { settleWithin } from './settleWithin';
