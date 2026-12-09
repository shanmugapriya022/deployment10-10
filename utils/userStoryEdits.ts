// Several copies of a user story (screen, browser, server, database) are merged
// on every save and refresh. The copy with the newest user edit decides the text.

interface EditableStory {
  summary?: string;
  description?: string;
  acceptanceCriteria?: string;
  contentUpdatedAt?: string | null;
}

const editTime = (story?: EditableStory | null) => Date.parse(story?.contentUpdatedAt || '') || 0;

/** Time for a new edit. Always later than the edited version, even if this device's clock is behind. */
export const nextStoryEditTime = (story?: EditableStory | null): string =>
  new Date(Math.max(Date.now(), editTime(story) + 1)).toISOString();

/** Returns `merged` with the text of whichever copy was edited last. Without a newer edit, `merged` is unchanged. */
export const withNewestStoryText = <T extends EditableStory>(merged: T, first?: EditableStory | null, second?: EditableStory | null): T => {
  if (editTime(first) === editTime(second)) return merged;
  const newest = editTime(first) > editTime(second) ? first! : second!;
  return {
    ...merged,
    summary: newest.summary,
    description: newest.description,
    acceptanceCriteria: newest.acceptanceCriteria,
    contentUpdatedAt: newest.contentUpdatedAt
  };
};
