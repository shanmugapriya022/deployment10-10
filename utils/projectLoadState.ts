/**
 * True while it is not yet known which project is open. "No project" alone is
 * ambiguous: it also describes a user who has none assigned. The credit bar
 * must show nothing until the project list has been answered for this user.
 */
export const isActiveProjectPending = (state: {
  hasActiveProject: boolean;
  /** False until the last-used project is restored; until then the first project in the list is a stand-in. */
  hasSelectedProject: boolean;
  userEmail?: string | null;
  /** The user whose project list has been answered by every source. */
  projectsAnsweredFor: string | null;
  projectVisibilityReady: boolean;
}): boolean => {
  if (state.hasActiveProject) return !state.hasSelectedProject;
  const email = (state.userEmail || '').toLowerCase().trim();
  if (!email) return false;
  return state.projectsAnsweredFor !== email || !state.projectVisibilityReady;
};
