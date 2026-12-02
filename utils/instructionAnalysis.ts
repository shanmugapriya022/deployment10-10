/**
 * Shared model for "Analyze Instructions First" on the AI Test Cases page.
 *
 * The AI analyzes free-form Refine Instructions into a structured, binding
 * specification (fields/columns, count, scope, exclusions, format rules).
 * Nothing here interprets the user's wording: interpretation is done by the
 * model. This module only validates the model's output and applies the
 * resulting specification consistently to generation, preview, saved test
 * cases and exports. It is imported by both the browser and the server.
 */

export type InstructionFieldValueType = 'text' | 'list';

export interface InstructionField {
  /** Stable camelCase key. Standard keys map onto built-in TestCase properties. */
  key: string;
  /** Column label shown in the UI and used as the export header. */
  label: string;
  valueType: InstructionFieldValueType;
  /** What the user expects this field to contain. */
  meaning?: string;
}

export interface InstructionAnalysis {
  /** Plain-language restatement of what the AI understood. */
  understanding: string;
  /** Whether the instructions are the requirement itself or a refinement of uploaded inputs. */
  inputRole: 'primary_requirement' | 'refinement';
  /** True only when the user restricted or specified which fields/columns to produce. */
  fieldsSpecified: boolean;
  /** Ordered output fields; empty when the default layout should be used. */
  fields: InstructionField[];
  /** Exact number of test cases requested, or null when not specified. */
  requestedCount: number | null;
  focus: string[];
  exclusions: string[];
  formatRules: string[];
  assumptions: string[];
  /** The exact instruction text that was analyzed. */
  sourceText: string;
  analyzedAt: string;
}

export interface StandardFieldDefinition {
  key: string;
  label: string;
  valueType: InstructionFieldValueType;
  meaning: string;
}

/**
 * Built-in TestCase properties the model may map a requested field onto
 * (by meaning). Anything else becomes a custom field.
 */
export const STANDARD_TEST_CASE_FIELDS: StandardFieldDefinition[] = [
  { key: 'title', label: 'Test Case Title', valueType: 'text', meaning: 'Short name / summary / objective of the test case' },
  { key: 'description', label: 'Description', valueType: 'text', meaning: 'Longer explanation of what the test case validates' },
  { key: 'preconditions', label: 'Preconditions', valueType: 'list', meaning: 'Setup or state required before execution' },
  { key: 'steps', label: 'Test Steps', valueType: 'list', meaning: 'Ordered actions the tester performs' },
  { key: 'testData', label: 'Test Data', valueType: 'list', meaning: 'Input values / data sets used by the test' },
  { key: 'expectedResult', label: 'Expected Result', valueType: 'text', meaning: 'Expected system behaviour / outcome' },
  { key: 'priority', label: 'Priority', valueType: 'text', meaning: 'High, Medium or Low' },
  { key: 'testType', label: 'Test Type', valueType: 'text', meaning: 'Functional, Non-Functional, UI, etc.' },
  { key: 'testIntent', label: 'Test Intent', valueType: 'text', meaning: 'Positive or Negative' },
];

const STANDARD_KEYS = new Set(STANDARD_TEST_CASE_FIELDS.map(field => field.key));

export const isStandardFieldKey = (key: string): boolean => STANDARD_KEYS.has(key);

/** Standard keys stored on a built-in TestCase property (preconditions is not). */
const PROPERTY_BACKED_KEYS = new Set(['title', 'description', 'steps', 'expectedResult', 'testData', 'priority', 'testType', 'testIntent']);

export const MAX_REQUESTED_TEST_CASES = 200;

const toStringArray = (value: any, max = 20): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .slice(0, max);
};

/** Converts any label into a safe camelCase identifier usable as a JSON key. */
export const toFieldKey = (raw: string): string => {
  const trimmed = String(raw || '').trim();
  // Already a usable identifier (e.g. "severityLevel"): keep its casing.
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(trimmed)) return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
  const words = trimmed
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  const key = words
    .map((word, index) => {
      const lower = word.toLowerCase();
      return index === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('')
    // JSON-schema property names must be ASCII identifiers for the model API.
    .replace(/[^A-Za-z0-9]/g, '');
  if (!key) return '';
  return /^[A-Za-z]/.test(key) ? key : `field${key}`;
};

/**
 * Validates and normalizes a raw analysis object returned by the model.
 * Never invents fields or counts: invalid values are dropped, not guessed.
 */
export const sanitizeInstructionAnalysis = (raw: any, sourceText: string): InstructionAnalysis => {
  const source = String(sourceText || '').trim();
  const data = raw && typeof raw === 'object' ? raw : {};

  const seenKeys = new Set<string>();
  const fields: InstructionField[] = [];
  (Array.isArray(data.fields) ? data.fields : []).forEach((field: any) => {
    if (!field || typeof field !== 'object') return;
    const label = String(field.label || field.key || '').trim();
    const requestedKey = String(field.key || '').trim();
    let key = isStandardFieldKey(requestedKey) ? requestedKey : toFieldKey(requestedKey || label);
    if (!key || !label) return;
    if (seenKeys.has(key)) return;
    const standard = STANDARD_TEST_CASE_FIELDS.find(def => def.key === key);
    const valueType: InstructionFieldValueType = standard
      ? standard.valueType
      : field.valueType === 'list' ? 'list' : 'text';
    seenKeys.add(key);
    fields.push({
      key,
      label: label.slice(0, 80),
      valueType,
      meaning: String(field.meaning || standard?.meaning || '').trim().slice(0, 300) || undefined,
    });
  });

  const fieldsSpecified = Boolean(data.fieldsSpecified) && fields.length > 0;

  const rawCount = Number(data.requestedCount);
  const requestedCount = Number.isFinite(rawCount) && rawCount >= 1
    ? Math.min(Math.floor(rawCount), MAX_REQUESTED_TEST_CASES)
    : null;

  return {
    understanding: String(data.understanding || '').trim().slice(0, 1500),
    inputRole: data.inputRole === 'primary_requirement' ? 'primary_requirement' : 'refinement',
    fieldsSpecified,
    fields: fieldsSpecified ? fields : [],
    requestedCount,
    focus: toStringArray(data.focus),
    exclusions: toStringArray(data.exclusions),
    formatRules: toStringArray(data.formatRules),
    assumptions: toStringArray(data.assumptions, 10),
    sourceText: source,
    analyzedAt: typeof data.analyzedAt === 'string' ? data.analyzedAt : new Date().toISOString(),
  };
};

/** True when the stored analysis was produced from exactly this instruction text. */
export const isAnalysisCurrent = (analysis: InstructionAnalysis | null | undefined, instructions: string): boolean =>
  Boolean(analysis && analysis.sourceText === String(instructions || '').trim());

/** Builds the binding directive block appended to every generation prompt. */
export const buildInstructionDirectiveText = (analysis: InstructionAnalysis): string => {
  const lines: string[] = [
    '========================================',
    'ANALYZED USER INSTRUCTIONS (BINDING SPECIFICATION):',
    '========================================',
    `Original instructions: """${analysis.sourceText}"""`,
    `Understood intent: ${analysis.understanding || 'Follow the original instructions exactly.'}`,
  ];

  if (analysis.inputRole === 'primary_requirement') {
    lines.push('The instructions themselves describe what to test. Use them as the primary requirement source together with any uploaded inputs.');
  } else {
    lines.push('Apply these instructions to the uploaded inputs (documents, screenshots, video). Cover the uploaded inputs within the scope the instructions allow.');
  }

  if (analysis.requestedCount) {
    lines.push(`COUNT: Return EXACTLY ${analysis.requestedCount} test case(s). Not more, not fewer.`);
  } else {
    lines.push('COUNT: No count was requested. Generate every relevant, distinct test case within the requested scope; do not pad with unrelated cases.');
  }

  if (analysis.fieldsSpecified) {
    lines.push(
      `FIELDS: Each test case must contain ONLY these fields, in this order: ${analysis.fields.map(field => `"${field.label}" (key "${field.key}"${field.valueType === 'list' ? ', list of strings' : ', text'}${field.meaning ? `: ${field.meaning}` : ''})`).join('; ')}.`,
      'Do not produce any other field. Ignore any other instruction in this prompt that asks for fields not listed here.'
    );
  }
  if (analysis.focus.length) lines.push(`SCOPE / FOCUS: ${analysis.focus.join(' | ')}`);
  if (analysis.exclusions.length) lines.push(`EXCLUDE: ${analysis.exclusions.join(' | ')}`);
  if (analysis.formatRules.length) lines.push(`FORMAT RULES: ${analysis.formatRules.join(' | ')}`);
  if (analysis.assumptions.length) lines.push(`INTERPRETATION NOTES: ${analysis.assumptions.join(' | ')}`);
  lines.push(
    'CONTENT DISCIPLINE: put in each field only what that field means. No commentary, notes, assumptions, labels, prefixes or explanations inside values, and no test cases outside the requested scope.',
    'Follow every part of the original instructions, including wording, ordering, language and any structure they describe; when the analysis and the original text differ, the original text wins.',
    'This specification overrides every generic default in this prompt (coverage categories, quantity, test data, field set, and formatting) wherever they differ.',
    '========================================'
  );
  return lines.join('\n');
};

export type FieldValue = string | string[];
export type FieldValues = Record<string, FieldValue>;

const normalizeFieldValue = (value: any, valueType: InstructionFieldValueType): FieldValue => {
  if (valueType === 'list') {
    if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean);
    const text = String(value ?? '').trim();
    return text ? text.split(/\r?\n/).map(item => item.trim()).filter(Boolean) : [];
  }
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean).join('\n');
  return String(value ?? '').trim();
};

const firstText = (value: FieldValue | undefined): string => {
  if (Array.isArray(value)) return value[0] || '';
  return value || '';
};

const PRIORITY_VALUES = ['High', 'Medium', 'Low'];

/**
 * Converts a model-produced `fields` object into TestCase properties. Only the
 * requested fields are populated; `title` is derived for internal listing when
 * it was not requested (it is not displayed or exported in that case).
 */
export const mapFieldValuesToTestCase = (rawFields: any, analysis: InstructionAnalysis) => {
  const source = rawFields && typeof rawFields === 'object' ? rawFields : {};
  const customFields: FieldValues = {};
  analysis.fields.forEach(field => {
    const lookup = source[field.key] ?? source[field.label];
    customFields[field.key] = normalizeFieldValue(lookup, field.valueType);
  });

  const result: Record<string, any> = {
    customFields,
    outputFields: analysis.fields.map(field => ({ ...field })),
  };

  const text = (key: string) => (typeof customFields[key] === 'string' ? (customFields[key] as string) : firstText(customFields[key]));
  const list = (key: string) => (Array.isArray(customFields[key]) ? (customFields[key] as string[]) : (customFields[key] ? [customFields[key] as string] : []));

  if ('title' in customFields) result.title = text('title');
  if ('description' in customFields) result.description = text('description');
  if ('steps' in customFields) result.steps = list('steps');
  if ('expectedResult' in customFields) result.expectedResult = text('expectedResult');
  if ('testData' in customFields) result.testDataSets = list('testData');
  if ('priority' in customFields) {
    const match = PRIORITY_VALUES.find(value => value.toLowerCase() === text('priority').toLowerCase());
    if (match) result.priority = match;
  }
  if ('testType' in customFields && text('testType')) result.testType = text('testType');
  if ('testIntent' in customFields) {
    const intent = text('testIntent').toLowerCase();
    if (intent === 'positive' || intent === 'negative') result.testIntent = intent === 'positive' ? 'Positive' : 'Negative';
  }

  if (!result.title) {
    const firstFilled = analysis.fields.map(field => firstText(customFields[field.key])).find(Boolean);
    result.title = (firstFilled || '').slice(0, 160);
  }
  return result;
};

/** Signature used to de-duplicate custom-layout cases (title may not exist). */
export const getFieldValuesSignature = (customFields: FieldValues | undefined): string =>
  JSON.stringify(customFields || {}).toLowerCase().replace(/\s+/g, ' ');

/** Reads a field value from a test case, falling back to the built-in property. */
export const getTestCaseFieldValue = (testCase: any, field: InstructionField): FieldValue => {
  const custom = testCase?.customFields?.[field.key];
  if (custom !== undefined) return custom;
  switch (field.key) {
    case 'title': return testCase?.title || '';
    case 'description': return testCase?.description || '';
    case 'steps': return Array.isArray(testCase?.steps) ? testCase.steps : [];
    case 'expectedResult': return testCase?.expectedResult || '';
    case 'testData': return Array.isArray(testCase?.testDataSets) ? testCase.testDataSets : [];
    case 'priority': return testCase?.priority || '';
    case 'testType': return testCase?.testType || '';
    case 'testIntent': return testCase?.testIntent || '';
    default: return '';
  }
};

/** True when the case carries a user-requested field layout. */
export const hasCustomLayout = (testCase: any): boolean =>
  Array.isArray(testCase?.outputFields) && testCase.outputFields.length > 0;

/** Whether a built-in field should be shown for this case. */
export const isFieldVisible = (testCase: any, key: string): boolean =>
  !hasCustomLayout(testCase) || testCase.outputFields.some((field: InstructionField) => field.key === key);

export const formatFieldValueForExport = (value: FieldValue, field: InstructionField): string => {
  if (Array.isArray(value)) {
    return field.key === 'steps'
      ? value.map((step, index) => (/^\s*\d+[.)]/.test(step) ? step : `${index + 1}. ${step}`)).join('\n')
      : value.join('\n');
  }
  return value || '';
};

/**
 * After a manual edit of the built-in properties, keep `customFields` in sync
 * so the preview, saved view and exports show the edited values.
 */
export const syncCustomFieldsFromStandard = <T extends Record<string, any>>(testCase: T): T => {
  if (!hasCustomLayout(testCase)) return testCase;
  const customFields: FieldValues = { ...(testCase.customFields || {}) };
  (testCase.outputFields as InstructionField[]).forEach(field => {
    if (!PROPERTY_BACKED_KEYS.has(field.key)) return;
    const value = getTestCaseFieldValue({ ...testCase, customFields: undefined }, field);
    customFields[field.key] = value;
  });
  return { ...testCase, customFields };
};

/**
 * Builds export rows. When every case has a user-requested layout only those
 * columns are exported; otherwise the legacy columns are kept and any custom
 * columns are appended so nothing is lost in mixed exports.
 */
export const buildLayoutAwareExportRows = (
  items: Array<{ testCase: any; legacyRow: Record<string, any> }>
): Record<string, any>[] => {
  if (items.length === 0) return [];
  const allCustom = items.every(item => hasCustomLayout(item.testCase));

  const customColumns: InstructionField[] = [];
  const seenLabels = new Set<string>();
  items.forEach(({ testCase }) => {
    if (!hasCustomLayout(testCase)) return;
    (testCase.outputFields as InstructionField[]).forEach(field => {
      const label = field.label;
      if (seenLabels.has(label)) return;
      seenLabels.add(label);
      customColumns.push(field);
    });
  });

  const legacyColumns = allCustom ? [] : Object.keys(items.find(item => !hasCustomLayout(item.testCase))!.legacyRow);
  const extraColumns = allCustom ? customColumns : customColumns.filter(field => !legacyColumns.includes(field.label));

  return items.map(({ testCase, legacyRow }) => {
    const row: Record<string, any> = {};
    legacyColumns.forEach(column => { row[column] = legacyRow[column] ?? ''; });
    extraColumns.forEach(field => {
      const own = hasCustomLayout(testCase)
        ? (testCase.outputFields as InstructionField[]).find(candidate => candidate.label === field.label)
        : undefined;
      row[field.label] = own ? formatFieldValueForExport(getTestCaseFieldValue(testCase, own), own) : '';
    });
    return row;
  });
};
