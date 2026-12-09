type AppEnvironment = 'production' | 'staging';

export interface ProjectEnvironmentDeletionState {
  projectId?: unknown;
  environment?: unknown;
  deleted?: unknown;
  hiddenItemIds?: unknown;
}

export function getDeletedProjectIdsForEnvironment(
  states: ProjectEnvironmentDeletionState[],
  environment: AppEnvironment
): Set<string> {
  return new Set(states
    .filter(state => state.environment === environment && state.deleted === true && typeof state.projectId === 'string')
    .map(state => String(state.projectId)));
}

export function filterProjectsForEnvironment<T extends { id: string }>(
  projects: T[],
  deletedProjectIds: Set<string>
): T[] {
  return projects.filter(project => !deletedProjectIds.has(project.id));
}

/** IDs of items deleted inside projects in one environment, by project ID. */
export function getHiddenItemIdsForEnvironment(
  states: ProjectEnvironmentDeletionState[],
  environment: AppEnvironment
): Map<string, Set<string>> {
  const hidden = new Map<string, Set<string>>();
  states.forEach(state => {
    if (state.environment !== environment || typeof state.projectId !== 'string' || !Array.isArray(state.hiddenItemIds)) return;
    const ids = state.hiddenItemIds.filter((id): id is string => typeof id === 'string');
    if (ids.length > 0) hidden.set(state.projectId, new Set(ids));
  });
  return hidden;
}

// Deleting an item inside a project hides it in one environment. The shared
// project keeps it: hideDeletedItems builds the copy that pages display, and
// keepHiddenItems puts the hidden data back whenever that copy is saved.

const ITEM_KINDS: Record<string, string> = {
  userStories: 'User story',
  scenarios: 'Scenario',
  manualTestCases: 'Test case',
  automationFolders: 'Folder',
  automationScripts: 'Script',
  recordedFlows: 'Recorded flow',
  uploadVideoFlows: 'Video flow',
  apiWorkspaces: 'API workspace',
  apiScenarios: 'API scenario',
  apiHistory: 'API request history',
  apiTestSuites: 'API suite',
  performanceScripts: 'Performance artifact',
  uiTestingFolders: 'Folder',
  uiTestingReports: 'UI report',
  uiTestingInputs: 'UI input',
  figmaDesignReviews: 'Figma review',
  uiComparisonReports: 'UI comparison'
};
const NESTED_KINDS: Record<string, string> = {
  testCases: 'Test case',
  collections: 'API collection',
  folders: 'API folder',
  requests: 'API request'
};
const MEMBER_KEYS = ['memberScenarioIds', 'memberStoryIds'];
const FOLDER_FIELDS = ['folderId', 'folderName', 'testCaseFolderId', 'parentFolderId', 'isRemovedFromIndividual'];

type HiddenIds = Set<string> | undefined;
type Item = Record<string, any>;
const listOf = (owner: any, key: string): Item[] => (Array.isArray(owner?.[key]) ? owner[key] : []);
const isFolderItem = (item: Item) => Boolean(item.isFolder) || /_FOLDER$/.test(String(item.scenarioId || item.storyId || ''));

export function hideDeletedItems<T extends object>(project: T, hiddenIds: HiddenIds): T {
  if (!hiddenIds || hiddenIds.size === 0) return project;

  const hiddenParents = new Map<string, string>();
  const membersOfHiddenFolders = new Set<string>();
  [...listOf(project, 'scenarios'), ...listOf(project, 'userStories')].forEach(item => {
    if (!hiddenIds.has(item?.id)) return;
    hiddenParents.set(item.id, item.parentFolderId || '');
    MEMBER_KEYS.forEach(key => (Array.isArray(item[key]) ? item[key] : []).forEach((id: string) => membersOfHiddenFolders.add(id)));
  });
  const visibleParent = (folderId: string): string => {
    const seen = new Set<string>();
    let current = folderId;
    while (current && hiddenIds.has(current) && !seen.has(current)) {
      seen.add(current);
      current = hiddenParents.get(current) || '';
    }
    return hiddenIds.has(current) ? '' : current;
  };
  const folderNames = (hidden: boolean) => new Set(listOf(project, 'automationFolders')
    .filter(folder => hiddenIds.has(folder?.id) === hidden)
    .map(folder => String(folder?.name || '').trim().toLowerCase()).filter(Boolean));
  const hiddenNames = folderNames(true);
  const visibleNames = folderNames(false);

  const display = (item: Item, key: string): Item => {
    const changes: Item = {};
    Object.keys(NESTED_KINDS).forEach(nestedKey => {
      const nested = listOf(item, nestedKey);
      if (nested.length === 0) return;
      const shown = displayList(nested, nestedKey);
      if (shown !== nested) changes[nestedKey] = shown;
    });
    MEMBER_KEYS.forEach(memberKey => {
      if (Array.isArray(item[memberKey]) && item[memberKey].some((id: string) => hiddenIds.has(id))) {
        changes[memberKey] = item[memberKey].filter((id: string) => !hiddenIds.has(id));
      }
    });
    // Items from a deleted folder move to its parent folder, or out of folders.
    const nameOnlyFolder = String(item.folderName || '').trim().toLowerCase();
    const usesNamedFolder = ['automationScripts', 'recordedFlows', 'uploadVideoFlows'].includes(key);
    if (hiddenIds.has(item.folderId) ||
      (!item.folderId && item.isRemovedFromIndividual && membersOfHiddenFolders.has(item.id)) ||
      (!item.folderId && usesNamedFolder && hiddenNames.has(nameOnlyFolder) && !visibleNames.has(nameOnlyFolder))) {
      const parent = visibleParent(item.folderId || '');
      changes.folderId = parent;
      changes.folderName = '';
      if ('isRemovedFromIndividual' in item) changes.isRemovedFromIndividual = Boolean(parent);
    }
    if (hiddenIds.has(item.testCaseFolderId)) changes.testCaseFolderId = undefined;
    if (hiddenIds.has(item.parentFolderId)) changes.parentFolderId = visibleParent(item.parentFolderId);
    return Object.keys(changes).length > 0 ? { ...item, ...changes } : item;
  };
  const displayList = (list: Item[], key: string): Item[] => {
    const shown = list.filter(item => !hiddenIds.has(item?.id)).map(item => (item ? display(item, key) : item));
    return shown.length === list.length && shown.every((item, index) => item === list[index]) ? list : shown;
  };

  const changes: Item = {};
  Object.keys(ITEM_KINDS).forEach(key => {
    const list = listOf(project, key);
    const shown = displayList(list, key);
    if (shown !== list) changes[key] = shown;
  });
  return Object.keys(changes).length > 0 ? { ...project, ...changes } : project;
}

/**
 * Returns `updated` (a project being saved from the displayed copy) with every
 * hidden item, folder link and folder member that `current` (the full shared
 * project) still has.
 */
export function keepHiddenItems<T extends object>(updated: T, current: object | null | undefined, hiddenIds: HiddenIds): T {
  if (!current || !hiddenIds || hiddenIds.size === 0) return updated;
  const displayed: Item = hideDeletedItems(current, hiddenIds);
  const same = (a: any, b: any) => (a || '') === (b || '');

  const keepList = (updatedList: Item[], currentList: Item[], displayedList: Item[]): Item[] => {
    const currentById = new Map(currentList.filter(item => item?.id).map(item => [item.id, item]));
    const displayedById = new Map(displayedList.filter(item => item?.id).map(item => [item.id, item]));
    // Hidden items go back to their shared position, so the other environment's order stays the same.
    const isHidden = (item: Item) => Boolean(item?.id) && hiddenIds.has(item.id) && currentById.has(item.id);
    const result = updatedList.filter(item => !isHidden(item)).map(item => {
      const full = currentById.get(item?.id);
      const shown = displayedById.get(item?.id);
      // When nothing in this item is hidden, both copies are the same object.
      if (!full || !shown || full === shown) return item;
      const next: Item = { ...item };
      Object.keys(NESTED_KINDS).forEach(key => {
        if (listOf(full, key) !== listOf(shown, key) && listOf(full, key).length > 0) {
          next[key] = keepList(listOf(item, key), listOf(full, key), listOf(shown, key));
        }
      });
      MEMBER_KEYS.forEach(key => {
        if (!Array.isArray(full[key])) return;
        const hiddenMembers = full[key].filter((id: string) => hiddenIds.has(id));
        if (hiddenMembers.length > 0) next[key] = Array.from(new Set([...(item[key] || []), ...hiddenMembers]));
      });
      const movedFields = FOLDER_FIELDS.filter(field => !same(full[field], shown[field]));
      // Keep the shared folder link unless the user really moved the item.
      if (movedFields.every(field => same(item[field], shown[field]) || same(item[field], full[field]))) {
        movedFields.forEach(field => { next[field] = full[field]; });
      }
      return next;
    });
    currentList.forEach((item, index) => {
      if (isHidden(item)) result.splice(Math.min(index, result.length), 0, item);
    });
    return result;
  };

  const next: Item = { ...updated };
  Object.keys(ITEM_KINDS).forEach(key => {
    const currentList = listOf(current, key);
    const displayedList = listOf(displayed, key);
    if (currentList.length > 0 && currentList !== displayedList) next[key] = keepList(listOf(updated, key), currentList, displayedList);
  });
  return next as T;
}

/**
 * Folders with the same name are merged when a project is saved. Creating a
 * folder again after deleting it therefore brings the deleted folder back.
 */
export function findRecreatedFolderIds(updated: object, current: object | null | undefined, hiddenIds: HiddenIds): string[] {
  if (!current || !hiddenIds || hiddenIds.size === 0) return [];
  const currentFolders = listOf(current, 'automationFolders');
  const currentIds = new Set(currentFolders.map(folder => folder?.id));
  const keyOf = (folder: Item) => [
    folder.type === 'script_generator' ? 'script' : folder.type || 'flow',
    String(folder.name || '').trim().toLowerCase(),
    folder.platform || 'web'
  ].join('|');
  const newKeys = new Set(listOf(updated, 'automationFolders').filter(folder => folder?.id && !currentIds.has(folder.id)).map(keyOf));
  return currentFolders.filter(folder => hiddenIds.has(folder?.id) && newKeys.has(keyOf(folder))).map(folder => folder.id);
}

export interface HiddenItem {
  id: string;
  /** Project list the item belongs to, such as `scenarios`. */
  list: string;
  kind: string;
  title: string;
  /** IDs to restore together: the item and everything deleted inside it. */
  restoreIds: string[];
}

/** Items deleted in this environment that can be restored. */
export function listHiddenItems(project: object | null | undefined, hiddenIds: HiddenIds): HiddenItem[] {
  if (!project || !hiddenIds || hiddenIds.size === 0) return [];
  const found = new Map<string, HiddenItem>();
  const nestedIds = (item: Item): string[] => Object.keys(NESTED_KINDS)
    .flatMap(key => listOf(item, key).flatMap(nested => [nested?.id, ...nestedIds(nested || {})]));
  const visit = (item: Item, list: string, kind: string) => {
    if (!item?.id) return;
    if (!hiddenIds.has(item.id)) {
      Object.keys(NESTED_KINDS).forEach(key => listOf(item, key).forEach(nested => visit(nested, list, NESTED_KINDS[key])));
      return;
    }
    if (found.has(item.id)) return;
    const ids = [item.id, ...nestedIds(item)].filter(Boolean).flatMap(id => [id, `TC-${id}`, String(id).replace(/^TC-/, '')]);
    found.set(item.id, {
      id: item.id,
      list: item.scenarioId === 'MANUAL_FOLDER' ? 'manualTestCases' : list,
      kind: isFolderItem(item) ? 'Folder' : kind,
      title: String(item.title || item.name || item.summary || item.testCaseId || item.url || item.id),
      restoreIds: Array.from(new Set(ids)).filter(id => hiddenIds.has(id))
    });
  };
  Object.keys(ITEM_KINDS).forEach(key => listOf(project, key).forEach(item => visit(item, key, ITEM_KINDS[key])));
  return Array.from(found.values());
}
