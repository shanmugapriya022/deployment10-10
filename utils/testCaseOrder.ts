/**
 * Keeps approved test cases in their natural order (TC-X-01, TC-X-02, ...,
 * TC-X-10) when they are copied into a Script Generator folder. Bulk approval
 * collected cases in project storage order, so the Script Generator page showed
 * them shuffled. Cases are grouped by their ID prefix in order of first
 * appearance and sorted numerically inside each group; cases without an ID keep
 * their position relative to their group.
 */
export interface OrderableCase {
  id?: string;
  testCaseId?: string;
}

const splitId = (value: string): { prefix: string; number: number | null } => {
  const match = value.trim().match(/^(.*?)(\d+)\s*$/);
  return match ? { prefix: match[1].toLowerCase(), number: Number(match[2]) } : { prefix: value.trim().toLowerCase(), number: null };
};

export const orderTestCasesNaturally = <T extends OrderableCase>(cases: T[]): T[] => {
  const groupOrder = new Map<string, number>();
  const decorated = cases.map((testCase, index) => {
    const { prefix, number } = splitId(String(testCase.testCaseId || ''));
    const group = testCase.testCaseId ? prefix : `__no_id_${index}`;
    if (!groupOrder.has(group)) groupOrder.set(group, groupOrder.size);
    return { testCase, index, group, number };
  });
  return decorated
    .sort((a, b) => {
      const groupDiff = groupOrder.get(a.group)! - groupOrder.get(b.group)!;
      if (groupDiff !== 0) return groupDiff;
      if (a.number !== null && b.number !== null && a.number !== b.number) return a.number - b.number;
      return a.index - b.index;
    })
    .map(entry => entry.testCase);
};
