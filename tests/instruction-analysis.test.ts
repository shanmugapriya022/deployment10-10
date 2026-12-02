import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeInstructionAnalysis,
  isAnalysisCurrent,
  buildInstructionDirectiveText,
  mapFieldValuesToTestCase,
  buildLayoutAwareExportRows,
  syncCustomFieldsFromStandard,
  isFieldVisible,
  toFieldKey,
} from '../utils/instructionAnalysis';

const titleAndSteps = sanitizeInstructionAnalysis({
  understanding: 'Generate 3 login test cases with only title and steps.',
  inputRole: 'primary_requirement',
  fieldsSpecified: true,
  fields: [
    { key: 'title', label: 'Title', valueType: 'text' },
    { key: 'steps', label: 'Test Steps', valueType: 'text' },
  ],
  requestedCount: 3,
  focus: ['login'],
  exclusions: [],
  formatRules: [],
  assumptions: [],
}, '  only title and steps, 3 login cases  ');

test('sanitize keeps requested fields, forces standard value types and trims source', () => {
  assert.equal(titleAndSteps.sourceText, 'only title and steps, 3 login cases');
  assert.equal(titleAndSteps.requestedCount, 3);
  assert.deepEqual(titleAndSteps.fields.map(field => [field.key, field.valueType]), [['title', 'text'], ['steps', 'list']]);
  assert.equal(isAnalysisCurrent(titleAndSteps, 'only title and steps, 3 login cases '), true);
  assert.equal(isAnalysisCurrent(titleAndSteps, 'only title'), false);
});

test('sanitize drops invalid counts and ignores fields when not specified', () => {
  const analysis = sanitizeInstructionAnalysis({ understanding: 'x', fieldsSpecified: false, fields: [{ key: 'title', label: 'Title' }], requestedCount: 0 }, 'x');
  assert.equal(analysis.requestedCount, null);
  assert.equal(analysis.fieldsSpecified, false);
  assert.deepEqual(analysis.fields, []);
  assert.equal(sanitizeInstructionAnalysis({ requestedCount: -4 }, 'x').requestedCount, null);
  assert.equal(sanitizeInstructionAnalysis({ requestedCount: 99999 }, 'x').requestedCount, 200);
});

test('custom field keys are sanitized and de-duplicated', () => {
  assert.equal(toFieldKey('Severity Level'), 'severityLevel');
  assert.equal(toFieldKey('1st Reviewer'), 'field1stReviewer');
  const analysis = sanitizeInstructionAnalysis({
    understanding: 'x', fieldsSpecified: true, requestedCount: 0,
    fields: [{ key: 'Severity Level', label: 'Severity' }, { key: 'severityLevel', label: 'Dup' }],
  }, 'x');
  assert.deepEqual(analysis.fields.map(field => field.key), ['severityLevel']);
});

test('directive text carries count and exact field list', () => {
  const text = buildInstructionDirectiveText(titleAndSteps);
  assert.match(text, /EXACTLY 3 test case/);
  assert.match(text, /ONLY these fields/);
  assert.match(text, /"Title"/);
});

test('mapping fills only requested fields and derives an internal title', () => {
  const stepsOnly = sanitizeInstructionAnalysis({
    understanding: 'x', fieldsSpecified: true, requestedCount: 0,
    fields: [{ key: 'steps', label: 'Steps', valueType: 'list' }, { key: 'module', label: 'Module', valueType: 'text' }],
  }, 'x');
  const mapped = mapFieldValuesToTestCase({ steps: ['Open app', 'Tap login'], module: 'Auth', expectedResult: 'ignored' }, stepsOnly);
  assert.deepEqual(mapped.steps, ['Open app', 'Tap login']);
  assert.equal(mapped.expectedResult, undefined);
  assert.equal(mapped.title, 'Open app');
  assert.deepEqual(mapped.customFields, { steps: ['Open app', 'Tap login'], module: 'Auth' });
  assert.equal(isFieldVisible(mapped, 'priority'), false);
  assert.equal(isFieldVisible(mapped, 'steps'), true);
});

test('exports contain only requested columns when every case has a layout', () => {
  const mapped = mapFieldValuesToTestCase({ title: 'Valid login', steps: ['Enter user', 'Submit'] }, titleAndSteps);
  const rows = buildLayoutAwareExportRows([{ testCase: mapped, legacyRow: { 'Test Case ID': 'TC-1', Priority: 'Medium' } }]);
  assert.deepEqual(rows, [{ Title: 'Valid login', 'Test Steps': '1. Enter user\n2. Submit' }]);
});

test('mixed exports keep legacy columns and append custom ones', () => {
  const mapped = mapFieldValuesToTestCase({ title: 'A', steps: ['s'] }, titleAndSteps);
  const rows = buildLayoutAwareExportRows([
    { testCase: { title: 'Legacy' }, legacyRow: { 'Test Case ID': 'TC-1', 'Test Case Title': 'Legacy' } },
    { testCase: mapped, legacyRow: { 'Test Case ID': 'TC-2', 'Test Case Title': 'A' } },
  ]);
  assert.deepEqual(Object.keys(rows[0]), ['Test Case ID', 'Test Case Title', 'Title', 'Test Steps']);
  assert.equal(rows[0].Title, '');
  assert.equal(rows[1]['Test Steps'], '1. s');
});

test('editing built-in properties syncs requested values without wiping preconditions', () => {
  const analysis = sanitizeInstructionAnalysis({
    understanding: 'x', fieldsSpecified: true, requestedCount: 0,
    fields: [{ key: 'title', label: 'Title' }, { key: 'preconditions', label: 'Preconditions', valueType: 'list' }],
  }, 'x');
  const mapped = mapFieldValuesToTestCase({ title: 'Old', preconditions: ['User exists'] }, analysis);
  const synced = syncCustomFieldsFromStandard({ ...mapped, title: 'New title' });
  assert.equal(synced.customFields.title, 'New title');
  assert.deepEqual(synced.customFields.preconditions, ['User exists']);
});
