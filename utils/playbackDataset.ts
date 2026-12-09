import type { RecordedFlow, RecordedStep } from '../types';
import { findOtpSteps } from './playbackRules';

/** Data-driven playback: puts the values of one dataset row into the recorded input steps. */

type Row = Record<string, any>;

const INPUT_ACTIONS = ['fill', 'type', 'select', 'selectOption'];
const FILLER_WORDS = new Set(['a', 'an', 'the', 'your', 'enter', 'please', 'for', 'field', 'input', 'textbox']);
// Too general to decide that "Product Name" belongs into a field called "Name".
const GENERAL_WORDS = new Set(['name', 'code', 'number', 'id', 'date', 'type', 'value', 'user', 'text']);

const normalizeKey = (key: string) => key.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const wordsOf = (key: string): Set<string> => new Set(
  key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/\be[ _-]?mail\b/g, 'email')
    .replace(/\b(?:zip|pin|post|postal)[ _-]?code\b|\bzip\b/g, 'postal')
    .replace(/\bmobile\b/g, 'phone')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word && !FILLER_WORDS.has(word))
    .map(word => word.length > 3 ? word.replace(/s$/, '') : word)
);
const contains = (all: Set<string>, part: Set<string>) => part.size > 0 && [...part].every(word => all.has(word));

const isInputStep = (step: RecordedStep) => INPUT_ACTIONS.includes(step.action) && typeof step.value === 'string';

/** Names of a field, also from selectors such as #user-name or [data-test="firstName"]. */
const fieldNames = (step: RecordedStep): string[] => {
  const primary = step.locator?.primary as any;
  const texts = [
    step.elementName,
    step.placeholder,
    primary?.name,
    primary?.structuredLocator?.name,
    (step as any).structuredLocator?.name,
    primary?.value
  ].filter((text): text is string => typeof text === 'string' && text.trim().length > 0);
  const names = texts.flatMap(text => {
    if (!/[[\]#>=]|:nth|^\/\//.test(text)) return [text];
    const attributes = [...text.matchAll(/([\w-]+)\s*[*^$~|]?=\s*["']([^"']+)["']/g)]
      .filter(match => !['role', 'type', 'class'].includes(match[1].toLowerCase()))
      .map(match => match[2]);
    return [...attributes, ...[...text.matchAll(/#([\w-]+)/g)].map(match => match[1])];
  });
  return [...new Set(names.map(name => name.trim()))];
};

/** 0: no match, 4: same name. */
const matchScore = (column: string, field: string): number => {
  const columnKey = normalizeKey(column);
  if (!columnKey) return 0;
  if (columnKey === normalizeKey(field)) return 4;
  const columnWords = wordsOf(column);
  const fieldWords = wordsOf(field);
  if (contains(columnWords, fieldWords) && contains(fieldWords, columnWords)) return 3;
  if (columnKey.length >= 3 && contains(fieldWords, columnWords)) return 2;
  if (contains(columnWords, fieldWords) && [...fieldWords].some(word => word.length >= 3 && !GENERAL_WORDS.has(word))) return 1;
  return 0;
};

export const applyDatasetRow = (flow: RecordedFlow, row: Row) => {
  const columns = Object.keys(row).filter(column => row[column] !== null && row[column] !== undefined);
  const valueOf = (column: string) => row[column] instanceof Date ? row[column].toISOString() : String(row[column]);
  const usedColumns = new Set<string>();
  let replacedSteps = 0;

  const steps = flow.steps.map(step => {
    if (!isInputStep(step)) return step;

    let replaced = false;
    let value = String(step.value).replace(/\{\{\s*([^{}]+?)\s*\}\}|\$\{\s*([^{}]+?)\s*\}/g, (match, braceName?: string, dollarName?: string) => {
      const column = columns.find(name => normalizeKey(name) === normalizeKey(braceName || dollarName || ''));
      if (!column) return match;
      replaced = true;
      usedColumns.add(column);
      return valueOf(column);
    });

    if (!replaced) {
      let best = 0;
      let bestColumn = '';
      for (const column of columns) {
        for (const field of fieldNames(step)) {
          const score = matchScore(column, field);
          if (score > best) {
            best = score;
            bestColumn = column;
          }
        }
      }
      if (bestColumn) {
        value = valueOf(bestColumn);
        replaced = true;
        usedColumns.add(bestColumn);
      }
    }

    if (!replaced) return step;
    replacedSteps++;
    return { ...step, value };
  });
  return { flow: { ...flow, steps }, replacedSteps, usedColumns: [...usedColumns] };
};

/**
 * Where data rows after the first one start. 0 means the whole flow in a new
 * browser, so every row is independent. Only a login with an OTP is reused, so
 * the tester does not need a new code for every row. That is impossible when
 * the rows log in with different data or the flow logs out.
 */
export const findRepeatStart = (flow: RecordedFlow, rows: Row[]): number => {
  const labelOf = (step: RecordedStep) => `${step.elementName || ''} ${step.placeholder || ''} ${step.locator?.primary?.value || ''}`;
  const otpSteps = findOtpSteps(flow.steps);
  if (otpSteps.size === 0) return 0;
  let start = Math.min(...otpSteps);
  while (start < flow.steps.length && (otpSteps.has(start) || ['wait', 'press', 'assertion'].includes(flow.steps[start].action))) start++;
  const next = flow.steps[start];
  if (next && ['click', 'submit'].includes(next.action) && /login|sign.?in|submit|verify|continue|proceed|confirm/i.test(labelOf(next))) start++;

  if (flow.steps.slice(start).some(step => /log.?out|sign.?out/i.test(labelOf(step)))) return 0;
  const loginValues = (row: Row) => JSON.stringify(applyDatasetRow(flow, row).flow.steps.slice(0, start).map(step => step.value));
  return new Set(rows.map(loginValues)).size > 1 ? 0 : start;
};

export const noMatchMessage = (flow: RecordedFlow, columns: string[]): string => {
  const fields = [...new Set(flow.steps.filter(isInputStep).map(step => fieldNames(step)[0] || 'unnamed field'))];
  return fields.length === 0
    ? 'This flow has no typing or selection steps, only clicks, so a data file cannot change anything in it. Remove the file, or record a flow that fills in a field (for example search, login or checkout details).'
    : `No file column matches a field in this flow. Fields in the flow: ${fields.join(', ')}. Columns in the file: ${columns.join(', ')}. Rename a column to one of these fields. Clicks, such as adding a product to the cart, cannot be changed by the file.`;
};
