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
