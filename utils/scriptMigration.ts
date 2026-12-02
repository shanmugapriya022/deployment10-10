/**
 * Script Migration helpers (framework-to-framework conversion of automation
 * suites). Pure functions shared by the browser orchestration, the AI service
 * and unit tests. The conversion itself is done by the AI; these helpers plan
 * batches, verify that every original test survived, and assemble the output.
 */

export interface MigrationFile {
  path: string;
  content: string;
}

export interface MigrationStack {
  tool: string;
  language: string;
}

/** Target frameworks offered by Script Migration and the languages each supports. */
export const MIGRATION_TARGETS: Array<{ tool: string; languages: string[] }> = [
  { tool: 'Playwright', languages: ['TypeScript', 'JavaScript', 'Python', 'Java', 'C#'] },
  { tool: 'Playwright (BDD/Cucumber)', languages: ['TypeScript', 'JavaScript', 'Java'] },
  { tool: 'Selenium', languages: ['Java', 'Python', 'C#', 'JavaScript', 'TypeScript'] },
  { tool: 'Selenium (BDD/Cucumber)', languages: ['Java', 'JavaScript', 'TypeScript'] },
  { tool: 'Cypress', languages: ['TypeScript', 'JavaScript'] },
  { tool: 'Cypress (BDD/Cucumber)', languages: ['TypeScript', 'JavaScript'] },
  { tool: 'Puppeteer', languages: ['TypeScript', 'JavaScript'] },
];

/** Source frameworks the user can declare (detection is confirmed by the AI plan). */
export const MIGRATION_SOURCES: string[] = [
  'Selenium', 'Selenium (BDD/Cucumber)', 'Cypress', 'Cypress (BDD/Cucumber)', 'Playwright',
  'Playwright (BDD/Cucumber)', 'Puppeteer', 'WebdriverIO', 'Protractor', 'TestCafe', 'Robot Framework', 'Other',
];

export const MIGRATION_LANGUAGES = ['TypeScript', 'JavaScript', 'Python', 'Java', 'C#'];

/** Hard limit on the source suite sent for migration (characters). */
export const MAX_MIGRATION_SOURCE_CHARS = 600_000;
/** Approximate source characters converted per AI request (keeps each response bounded). */
export const MIGRATION_BATCH_CHARS = 20_000;

export const isSameStack = (a: MigrationStack, b: MigrationStack): boolean =>
  a.tool.trim().toLowerCase() === b.tool.trim().toLowerCase() &&
  a.language.trim().toLowerCase() === b.language.trim().toLowerCase();

export const languagesForTarget = (tool: string): string[] =>
  MIGRATION_TARGETS.find(target => target.tool === tool)?.languages || MIGRATION_LANGUAGES;

export const totalSourceChars = (files: MigrationFile[]): number =>
  files.reduce((sum, file) => sum + (file.content?.length || 0), 0);

/** Normalizes a path for comparison (slashes, leading ./, case). */
export const normalizePath = (path: string): string =>
  String(path || '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '').toLowerCase();

export interface MigrationPlanEntry {
  sourcePath: string;
  targetPath: string;
  role?: string;
}

export interface MigrationPlanTest {
  sourcePath: string;
  sourceTitle: string;
  targetPath: string;
  /** Exact title / identifier the migrated test must carry (used for verification). */
  targetTestName: string;
}

export interface MigrationPlan {
  detectedSource: MigrationStack;
  summary: string;
  fileMap: MigrationPlanEntry[];
  newFiles: Array<{ targetPath: string; purpose: string }>;
  tests: MigrationPlanTest[];
  apiMappings: string[];
  risks: string[];
}

const strings = (value: any, max = 50): string[] =>
  Array.isArray(value) ? value.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, max) : [];

/** Validates a model-produced plan against the real source file list. */
export const sanitizeMigrationPlan = (raw: any, sourceFiles: MigrationFile[], fallbackSource: MigrationStack): MigrationPlan => {
  const data = raw && typeof raw === 'object' ? raw : {};
  const sourceByPath = new Map(sourceFiles.map(file => [normalizePath(file.path), file.path]));

  const fileMap: MigrationPlanEntry[] = [];
  const mappedSources = new Set<string>();
  (Array.isArray(data.fileMap) ? data.fileMap : []).forEach((entry: any) => {
    const sourcePath = sourceByPath.get(normalizePath(entry?.sourcePath));
    const targetPath = String(entry?.targetPath || '').trim().replace(/\\/g, '/');
    if (!sourcePath || !targetPath) return;
    fileMap.push({ sourcePath, targetPath, role: String(entry?.role || '').trim() || undefined });
    mappedSources.add(normalizePath(sourcePath));
  });

  const newFiles = (Array.isArray(data.newFiles) ? data.newFiles : [])
    .map((entry: any) => ({ targetPath: String(entry?.targetPath || '').trim().replace(/\\/g, '/'), purpose: String(entry?.purpose || '').trim() }))
    .filter((entry: { targetPath: string }) => entry.targetPath);

  const tests: MigrationPlanTest[] = (Array.isArray(data.tests) ? data.tests : [])
    .map((test: any) => ({
      sourcePath: sourceByPath.get(normalizePath(test?.sourcePath)) || String(test?.sourcePath || ''),
      sourceTitle: String(test?.sourceTitle || '').trim(),
      targetPath: String(test?.targetPath || '').trim().replace(/\\/g, '/'),
      targetTestName: String(test?.targetTestName || '').trim(),
    }))
    .filter((test: MigrationPlanTest) => test.sourceTitle && test.targetPath && test.targetTestName);

  const detected = data.detectedSource && typeof data.detectedSource === 'object' ? data.detectedSource : {};
  return {
    detectedSource: {
      tool: String(detected.tool || '').trim() || fallbackSource.tool,
      language: String(detected.language || '').trim() || fallbackSource.language,
    },
    summary: String(data.summary || '').trim(),
    fileMap,
    newFiles,
    tests,
    apiMappings: strings(data.apiMappings),
    risks: strings(data.risks),
  };
};

/** Source files the plan did not map anywhere (so they can be reported or retried). */
export const unmappedSourceFiles = (plan: MigrationPlan, sourceFiles: MigrationFile[]): MigrationFile[] => {
  const mapped = new Set(plan.fileMap.map(entry => normalizePath(entry.sourcePath)));
  return sourceFiles.filter(file => !mapped.has(normalizePath(file.path)));
};

/**
 * Groups target files into conversion batches so each AI response stays
 * bounded. A target produced from several source files stays in one batch.
 */
export const planConversionBatches = (
  plan: MigrationPlan,
  sourceFiles: MigrationFile[],
  maxChars: number = MIGRATION_BATCH_CHARS
): string[][] => {
  const sizeBySource = new Map(sourceFiles.map(file => [normalizePath(file.path), file.content.length]));
  const targetSizes = new Map<string, number>();
  plan.fileMap.forEach(entry => {
    targetSizes.set(entry.targetPath, (targetSizes.get(entry.targetPath) || 0) + (sizeBySource.get(normalizePath(entry.sourcePath)) || 0));
  });
  plan.newFiles.forEach(file => {
    if (!targetSizes.has(file.targetPath)) targetSizes.set(file.targetPath, 1500);
  });

  const batches: string[][] = [];
  let current: string[] = [];
  let currentSize = 0;
  Array.from(targetSizes.entries()).forEach(([targetPath, size]) => {
    if (current.length > 0 && currentSize + size > maxChars) {
      batches.push(current);
      current = [];
      currentSize = 0;
    }
    current.push(targetPath);
    currentSize += size;
  });
  if (current.length > 0) batches.push(current);
  return batches;
};

/** Merges converted files; later results replace earlier ones for the same path. */
export const mergeConvertedFiles = (existing: MigrationFile[], incoming: MigrationFile[]): MigrationFile[] => {
  const byPath = new Map<string, MigrationFile>();
  [...existing, ...incoming].forEach(file => {
    const path = String(file?.path || '').trim().replace(/\\/g, '/');
    const content = String(file?.content ?? '');
    if (!path || !content.trim()) return;
    byPath.set(normalizePath(path), { path, content });
  });
  return Array.from(byPath.values());
};

const compact = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Flow-preservation check: every test found in the source must exist in the
 * migrated suite under its planned name (in its planned file when present).
 */
export const findMissingTests = (plan: MigrationPlan, convertedFiles: MigrationFile[]): MigrationPlanTest[] => {
  const byPath = new Map(convertedFiles.map(file => [normalizePath(file.path), compact(file.content)]));
  const allContent = compact(convertedFiles.map(file => file.content).join('\n'));
  return plan.tests.filter(test => {
    const name = compact(test.targetTestName);
    const fileContent = byPath.get(normalizePath(test.targetPath));
    return !(fileContent ? fileContent.includes(name) : allContent.includes(name));
  });
};

/** Planned target files that were not produced by the conversion. */
export const findMissingTargetFiles = (plan: MigrationPlan, convertedFiles: MigrationFile[]): string[] => {
  const produced = new Set(convertedFiles.map(file => normalizePath(file.path)));
  const planned = new Set([...plan.fileMap.map(entry => entry.targetPath), ...plan.newFiles.map(file => file.targetPath)]);
  return Array.from(planned).filter(path => !produced.has(normalizePath(path)));
};

const LANG_TAGS: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', py: 'python', java: 'java',
  cs: 'csharp', json: 'json', xml: 'xml', yml: 'yaml', yaml: 'yaml', feature: 'gherkin', md: 'markdown',
};

/** Same markdown layout the repository uses for multi-file suites. */
export const buildSuiteMarkdown = (files: MigrationFile[]): string =>
  files.map(file => {
    const ext = (file.path.split('.').pop() || '').toLowerCase();
    return `### \`${file.path}\`\n\`\`\`${LANG_TAGS[ext] || ext}\n${file.content}\n\`\`\``;
  }).join('\n\n');
