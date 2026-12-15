/**
 * The Firestore collection projects/{id}/folders also holds Automation folders
 * ({ id, name, type, platform }). Reading every record there as a user story
 * folder listed them on the User Story page as empty "Untitled Folder" rows,
 * and copied them into the project's userStories.
 *
 * User story folders never have a type or platform. A record that does, and has
 * neither its own title nor any stories, belongs to Automation.
 */
export const isAutomationFolderRecord = (record: any): boolean => {
  if (!record || typeof record !== 'object') return false;
  if (!record.name || !(record.type || record.platform)) return false;
  if (record.storyId && record.storyId !== 'USERSTORY_FOLDER') return false;
  const title = String(record.summary || '').trim();
  if (title && title !== 'Untitled Folder') return false;
  return !Array.isArray(record.memberStoryIds) || record.memberStoryIds.length === 0;
};

export const withoutAutomationFolders = <T>(records: T[] | null | undefined): T[] =>
  (records || []).filter(record => !isAutomationFolderRecord(record));
