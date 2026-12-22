import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REGISTRATION_SOURCES,
  REGISTRATION_SOURCE_DETAIL_MAX,
  formatRegistrationSource,
  getRegistrationSourceError,
  normalizeSourceDetail
} from '../utils/registrationSource.ts';

test('the dropdown offers the six agreed answers in order', () => {
  assert.deepEqual(REGISTRATION_SOURCES.map(option => option.label),
    ['LinkedIn', 'IITM Research Park', 'QAonCloud', 'Google', 'Social Media', 'Others']);
});

test('an answer is mandatory and unknown values are refused', () => {
  for (const value of ['', undefined, null, 'newspaper', {}]) {
    assert.notEqual(getRegistrationSourceError(value, 'x'), '');
  }
  for (const value of ['linkedin', 'iitm_research_park', 'qaoncloud', 'google']) {
    assert.equal(getRegistrationSourceError(value, ''), '');
  }
});

test('Social Media and Others need their text box filled', () => {
  for (const value of ['social_media', 'others']) {
    assert.notEqual(getRegistrationSourceError(value, ''), '');
    assert.notEqual(getRegistrationSourceError(value, '   '), '');
    assert.equal(getRegistrationSourceError(value, 'Instagram'), '');
  }
});

test('the answer is shown in plain words, and text is dropped when not asked for', () => {
  assert.equal(formatRegistrationSource('social_media', '  Insta \n gram '), 'Social Media: Insta gram');
  assert.equal(formatRegistrationSource('linkedin', 'left over'), 'LinkedIn');
  assert.equal(formatRegistrationSource(undefined), '');
  assert.equal(normalizeSourceDetail('others', 'a'.repeat(500)).length, REGISTRATION_SOURCE_DETAIL_MAX);
});

test('the approvals page is in the part of the menu that is always drawn, at the top', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const menu = app.slice(app.indexOf('const mainNavItems = ['), app.indexOf('const executionSubItems'));
  assert.ok(menu.includes("id: 'user_approvals'"));
  assert.ok(menu.indexOf("id: 'user_approvals'") < menu.indexOf("id: 'dashboard'"));
});
