type AppEnvironment = 'production' | 'staging';

export interface ProjectEnvironmentDeletionState {
  projectId?: unknown;
  environment?: unknown;
  deleted?: unknown;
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
