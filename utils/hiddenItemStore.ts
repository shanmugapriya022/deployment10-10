// Items deleted inside projects in the current environment only. The server
// holds the list; changes show immediately and are undone if saving them fails.

type SaveChange = (projectId: string, itemIds: string[], deleted: boolean) => Promise<unknown>;

const NONE: ReadonlySet<string> = new Set();
let saved = new Map<string, Set<string>>();
let pending: Array<{ projectId: string; itemIds: string[]; deleted: boolean }> = [];
let visible = new Map<string, Set<string>>();
const listeners = new Set<() => void>();

const refresh = () => {
  const next = new Map(Array.from(saved, ([projectId, ids]) => [projectId, new Set(ids)] as const));
  pending.forEach(({ projectId, itemIds, deleted }) => {
    const ids = next.get(projectId) || new Set<string>();
    itemIds.forEach(id => (deleted ? ids.add(id) : ids.delete(id)));
    next.set(projectId, ids);
  });
  visible = next;
  listeners.forEach(listener => listener());
};

export const subscribeHiddenItems = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const getAllHiddenItems = () => visible;
export const getHiddenItemIds = (projectId: string) => (visible.get(projectId) || NONE) as Set<string>;

/** Replaces the list with what the server returned. */
export const setSavedHiddenItems = (items: Map<string, Set<string>>) => {
  saved = items;
  refresh();
};

export const changeHiddenItems = async (projectId: string, itemIds: string[], deleted: boolean, save: SaveChange): Promise<void> => {
  const ids = Array.from(new Set(itemIds.filter(id => typeof id === 'string' && id.trim())));
  if (!projectId || ids.length === 0) return;
  const change = { projectId, itemIds: ids, deleted };
  pending = [...pending, change];
  refresh();
  try {
    await save(projectId, ids, deleted);
    // Apply only this change: replies to overlapping changes can arrive out of order.
    const next = new Set(saved.get(projectId));
    ids.forEach(id => (deleted ? next.add(id) : next.delete(id)));
    saved = new Map(saved).set(projectId, next);
  } finally {
    pending = pending.filter(item => item !== change);
    refresh();
  }
};
