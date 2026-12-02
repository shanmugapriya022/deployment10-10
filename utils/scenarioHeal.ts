/**
 * Scenario self-heal: finds scenarios whose description / expected result /
 * scenario ID are blank in Firestore but present in the merged copy (restored
 * from this browser's local backup). Those merged copies are written back so
 * the text is available on every device and URL, not only in one browser.
 */

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const HEALABLE_FIELDS = ['description', 'expectedResults', 'scenarioId'] as const;

export const findScenariosToHeal = <T extends { id?: string }>(firestoreScenarios: T[], mergedScenarios: T[]): T[] => {
  const stored = new Map((firestoreScenarios || []).filter(s => s?.id).map(s => [String(s.id), s as any]));
  return (mergedScenarios || []).filter((merged: any) => {
    if (!merged?.id || merged.isFolder) return false;
    const record = stored.get(String(merged.id));
    if (!record) return false;
    return HEALABLE_FIELDS.some(field => !text(record[field]) && Boolean(text(merged[field])));
  });
};
