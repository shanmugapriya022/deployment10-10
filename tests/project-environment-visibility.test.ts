import assert from 'node:assert/strict';
import { filterProjectsForEnvironment, getDeletedProjectIdsForEnvironment } from '../utils/projectEnvironmentVisibility';

const sharedProjects = [{ id: 'shared-project', name: 'Shared' }, { id: 'another-project', name: 'Another' }];
const states = [
  { projectId: 'shared-project', environment: 'production', deleted: true },
  { projectId: 'another-project', environment: 'staging', deleted: true },
  { projectId: 'another-project', environment: 'production', deleted: false }
];

const productionDeleted = getDeletedProjectIdsForEnvironment(states, 'production');
const stagingDeleted = getDeletedProjectIdsForEnvironment(states, 'staging');

assert.deepEqual(filterProjectsForEnvironment(sharedProjects, productionDeleted).map(project => project.id), ['another-project']);
assert.deepEqual(filterProjectsForEnvironment(sharedProjects, stagingDeleted).map(project => project.id), ['shared-project']);
assert.deepEqual(filterProjectsForEnvironment(sharedProjects, new Set()).map(project => project.id), ['shared-project', 'another-project']);
console.log('Production and Staging tombstones hide projects independently while shared project data remains unchanged.');
