/**
 * Appending newly generated test cases to an existing folder.
 *
 * A regeneration for the same scenario produces the same numbered IDs
 * (TC-<scenario>-01, -02, ...). Those are new cases and must be kept, so a
 * colliding testCaseId is renumbered after the folder's highest number. Only a
 * case with the same record id, or the same title and steps as a case already
 * in the folder, is treated as a duplicate.
 */
export interface AppendableCase {
  id: string;
  testCaseId?: string;
  title?: string;
  steps?: string[];
}

const normalize = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const contentKey = (testCase: AppendableCase) =>
  `${normalize(testCase.title)}::${(Array.isArray(testCase.steps) ? testCase.steps : []).map(normalize).join('|')}`;

const splitCaseId = (testCaseId: string): { prefix: string; number: number; width: number } | null => {
  const match = testCaseId.match(/^(.*?)(\d+)$/);
  if (!match) return null;
  return { prefix: match[1], number: Number(match[2]), width: match[2].length };
};

export const appendGeneratedCases = <T extends AppendableCase>(existingCases: T[], incoming: T[]): T[] => {
  const existingIds = new Set(existingCases.map(testCase => testCase.id));
  const seenContent = new Set(existingCases.map(contentKey));
  const usedCaseIds = new Set(existingCases.map(testCase => normalize(testCase.testCaseId)).filter(Boolean));
  const highestByPrefix = new Map<string, number>();
  const track = (testCaseId?: string) => {
    const parts = testCaseId ? splitCaseId(testCaseId.trim()) : null;
    if (!parts) return;
    const key = parts.prefix.toLowerCase();
    highestByPrefix.set(key, Math.max(highestByPrefix.get(key) || 0, parts.number));
  };
  existingCases.forEach(testCase => track(testCase.testCaseId));

  const appended: T[] = [];
  for (const testCase of incoming) {
    if (existingIds.has(testCase.id)) continue;
    const key = contentKey(testCase);
    if (seenContent.has(key)) continue;
    seenContent.add(key);

    let next = testCase;
    const caseId = (testCase.testCaseId || '').trim();
    if (caseId && usedCaseIds.has(normalize(caseId))) {
      const parts = splitCaseId(caseId);
      const prefix = parts ? parts.prefix : `${caseId}-`;
      const width = parts ? parts.width : 2;
      const prefixKey = prefix.toLowerCase();
      let number = (highestByPrefix.get(prefixKey) || 0) + 1;
      let candidate = `${prefix}${String(number).padStart(width, '0')}`;
      while (usedCaseIds.has(normalize(candidate))) {
        number += 1;
        candidate = `${prefix}${String(number).padStart(width, '0')}`;
      }
      next = { ...testCase, testCaseId: candidate };
    }
    usedCaseIds.add(normalize(next.testCaseId));
    track(next.testCaseId);
    appended.push(next);
  }
  return appended;
};
