/**
 * Project ID stored on a credit (token) log.
 *
 * A log's project ID decides which project's credits it counts against, so a
 * made-up ID ("proj-<name>") is never counted for a real project: the charge
 * appeared for a moment and then disappeared. When a caller passes no ID, use
 * the open project's real ID if its name matches; only otherwise fall back to
 * the old name-based ID.
 */
export const resolveLogProjectId = (
  explicitId: string | undefined | null,
  projectName: string,
  activeProject: { id?: string | null; name?: string | null } = {}
): string => {
  const given = String(explicitId || '').trim();
  if (given) return given;
  const name = String(projectName || '').trim();
  const activeId = String(activeProject.id || '').trim();
  const activeName = String(activeProject.name || '').trim();
  if (activeId && activeName && name && activeName.toLowerCase() === name.toLowerCase()) return activeId;
  return `proj-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
};

const alphanumeric = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * True when `logProjectId` is the name-based alias ID ("proj-<name>") of the
 * project called `projectName`.
 *
 * Every project's plan is stored twice in Firestore: under its real ID and
 * under this alias. Charges recorded while the alias plan was loaded carry the
 * alias ID, so they belong to the project with that name and must count the
 * same way whichever of the two plan records is cached.
 */
export const isProjectNameAliasId = (
  logProjectId: string | undefined | null,
  projectName: string | undefined | null
): boolean => {
  const id = String(logProjectId || '').trim().toLowerCase();
  if (!id.startsWith('proj-')) return false;
  const name = alphanumeric(String(projectName || ''));
  return Boolean(name) && alphanumeric(id.slice('proj-'.length)) === name;
};

/**
 * Credits used in one cycle never go down: there are no refunds within a
 * cycle. Different sources (backend API, Firestore listener, cached plan
 * records) can briefly hold an incomplete list of charges, which made the
 * credit bar jump between two values. Keep the highest value seen for the
 * project's current cycle; a renewal (later cycle start) starts again.
 */
export interface CycleUsageMark {
  cycleStart: number;
  used: number;
}

export const applyCycleUsageMark = (
  marks: Map<string, CycleUsageMark>,
  projectKey: string,
  cycleStart: number,
  used: number
): number => {
  if (!projectKey) return used;
  const existing = marks.get(projectKey);
  if (!existing || cycleStart > existing.cycleStart) {
    marks.set(projectKey, { cycleStart, used });
    return used;
  }
  if (cycleStart < existing.cycleStart) {
    // A plan record from an older cycle is stale (cycles only move forward),
    // so the current cycle's mark stays the displayed value.
    return existing.used;
  }
  const highest = Math.max(existing.used, used);
  existing.used = highest;
  return highest;
};
