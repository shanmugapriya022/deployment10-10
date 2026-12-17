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
export const MAX_MIGRATION_SOURCE_CHARS = 3_000_000;
/** Approximate source characters converted per AI request (keeps each response bounded). */
export const MIGRATION_BATCH_CHARS = 20_000;
/** Largest part of a suite planned in one AI request; bigger suites are planned in parts. */
export const PLAN_CHUNK_CHARS = 120_000;
export const PLAN_CHUNK_FILES = 30;
/** Source context sent with each conversion request. */
export const CONVERSION_CONTEXT_CHARS = 150_000;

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

/** Splits a suite into parts small enough to plan in one AI request each. */
export const planningChunks = (
  sourceFiles: MigrationFile[],
  maxChars: number = PLAN_CHUNK_CHARS,
  maxFiles: number = PLAN_CHUNK_FILES
): MigrationFile[][] => {
  const chunks: MigrationFile[][] = [];
  let current: MigrationFile[] = [];
  let size = 0;
  sourceFiles.forEach(file => {
    if (current.length > 0 && (size + file.content.length > maxChars || current.length >= maxFiles)) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(file);
    size += file.content.length;
  });
  if (current.length > 0) chunks.push(current);
  return chunks;
};

/** Joins the plans of a suite's parts into one plan, without duplicate entries. */
export const mergeMigrationPlans = (plans: MigrationPlan[]): MigrationPlan => {
  if (plans.length === 1) return plans[0];
  const uniqueBy = <T,>(items: T[], key: (item: T) => string): T[] =>
    Array.from(new Map(items.map(item => [key(item), item] as const).reverse()).values()).reverse();
  // The stack found in most tests is the suite's stack (a part may hold only data files).
  const votes = new Map<string, { stack: MigrationStack; count: number }>();
  plans.forEach(plan => {
    const key = `${plan.detectedSource.tool}|${plan.detectedSource.language}`.toLowerCase();
    const vote = votes.get(key) || { stack: plan.detectedSource, count: 0 };
    vote.count += 1 + plan.tests.length;
    votes.set(key, vote);
  });
  const fileMap = uniqueBy(plans.flatMap(plan => plan.fileMap), entry => normalizePath(entry.sourcePath));
  const mappedTargets = new Set(fileMap.map(entry => normalizePath(entry.targetPath)));
  return {
    detectedSource: Array.from(votes.values()).sort((a, b) => b.count - a.count)[0].stack,
    summary: plans[0].summary,
    fileMap,
    newFiles: uniqueBy(plans.flatMap(plan => plan.newFiles), file => normalizePath(file.targetPath))
      .filter(file => !mappedTargets.has(normalizePath(file.targetPath))),
    tests: uniqueBy(plans.flatMap(plan => plan.tests), test => [normalizePath(test.sourcePath), test.sourceTitle, test.targetTestName].join('|')),
    apiMappings: Array.from(new Set(plans.flatMap(plan => plan.apiMappings))).slice(0, 80),
    risks: Array.from(new Set(plans.flatMap(plan => plan.risks))).slice(0, 80),
  };
};

/**
 * Source files one conversion request needs: the whole suite when it is small;
 * otherwise the files being converted plus the files they refer to by name
 * (page objects, helpers), so method names stay consistent across requests.
 */
export const conversionContext = (
  plan: MigrationPlan,
  sourceFiles: MigrationFile[],
  targetPaths: string[],
  maxChars: number = CONVERSION_CONTEXT_CHARS
): MigrationFile[] => {
  if (totalSourceChars(sourceFiles) <= maxChars) return sourceFiles;
  const targets = new Set(targetPaths.map(normalizePath));
  const wanted = new Set(plan.fileMap.filter(entry => targets.has(normalizePath(entry.targetPath))).map(entry => normalizePath(entry.sourcePath)));
  const context = sourceFiles.filter(file => wanted.has(normalizePath(file.path)));
  const words = new Set(context.flatMap(file => file.content.match(/[A-Za-z_][\w-]*/g) || []));
  let size = totalSourceChars(context);
  sourceFiles.forEach(file => {
    if (wanted.has(normalizePath(file.path))) return;
    const name = (file.path.split('/').pop() || '').replace(/\..*$/, '');
    if (name.length < 3 || !words.has(name) || size + file.content.length > maxChars) return;
    context.push(file);
    size += file.content.length;
  });
  return context;
};

/**
 * Files whose content is already right for the target: Gherkin features when
 * both sides are BDD, and test data. They are copied exactly, never rewritten.
 */
export const copyUnchangedFiles = (
  plan: MigrationPlan,
  sourceFiles: MigrationFile[],
  target: MigrationStack,
  instructions?: string
): MigrationFile[] => {
  if (instructions?.trim()) return [];
  const isBdd = (stack: MigrationStack) => /bdd|cucumber/i.test(stack.tool);
  const extension = (path: string) => (path.split('.').pop() || '').toLowerCase();
  const sources = new Map(sourceFiles.map(file => [normalizePath(file.path), file]));
  const uses = new Map<string, number>();
  plan.fileMap.forEach(entry => uses.set(normalizePath(entry.targetPath), (uses.get(normalizePath(entry.targetPath)) || 0) + 1));
  const hasFeatures = sourceFiles.some(file => extension(file.path) === 'feature');
  return plan.fileMap.flatMap(entry => {
    const source = sources.get(normalizePath(entry.sourcePath));
    const ext = extension(entry.sourcePath);
    if (!source || ext !== extension(entry.targetPath) || uses.get(normalizePath(entry.targetPath)) !== 1) return [];
    const unchanged = (ext === 'feature' && hasFeatures && isBdd(target)) || ['csv', 'tsv', 'sql'].includes(ext) ||
      (['json', 'txt', 'xml', 'yml', 'yaml'].includes(ext) && /data|fixture/i.test(entry.role || ''));
    return unchanged ? [{ path: entry.targetPath, content: source.content }] : [];
  });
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

// ---------------------------------------------------------------------------
// Source-file resolution for repository scripts
// ---------------------------------------------------------------------------

const STORAGE_PLACEHOLDER = /\[(?:trimmed|truncated) for Firestore\]|content preserved in local storage|\[trimmed in Firestore recovery copy\]/i;

/** A file is usable for migration only when it carries real, untrimmed code. */
export const isUsableSourceFile = (file: Partial<MigrationFile> | null | undefined): file is MigrationFile =>
  Boolean(file && typeof file.path === 'string' && file.path.trim() &&
    typeof file.content === 'string' && file.content.trim() && !STORAGE_PLACEHOLDER.test(file.content));

/** Markdown that is a real suite document (not a stub or a trimmed copy). */
const isUsableMarkdown = (content: unknown): content is string =>
  typeof content === 'string' && content.trim().length > 0 && !STORAGE_PLACEHOLDER.test(content) &&
  !content.startsWith('/* POM Suite') && !content.startsWith('/* Generated script');

const baseName = (path: string) => normalizePath(path).split('/').pop() || normalizePath(path);

export interface ScriptSourceCandidate {
  files?: Array<{ path?: string; content?: string }>;
  content?: string;
}

export interface ResolvedScriptSource {
  files: MigrationFile[];
  /** Paths the script lists whose code could not be found anywhere. */
  missingPaths: string[];
}

/**
 * Resolves a repository script's real source files from every place its code
 * may be stored (the script itself, backups, the payload store). `candidates`
 * are consulted in order; `parseMarkdown` splits a suite document into files.
 * Expected paths come from the script's file list; when it has none, the
 * first candidate that yields usable files defines the suite.
 */
export const resolveScriptSourceFiles = (
  script: ScriptSourceCandidate,
  candidates: ScriptSourceCandidate[],
  parseMarkdown: (markdown: string) => Array<{ path: string; content: string }>
): ResolvedScriptSource => {
  const sources: MigrationFile[][] = [script, ...candidates].map(candidate => {
    const direct = (candidate?.files || []).filter(isUsableSourceFile).map(file => ({ path: file.path, content: file.content }));
    const parsed = isUsableMarkdown(candidate?.content)
      ? parseMarkdown(candidate!.content!).filter(isUsableSourceFile).map(file => ({ path: file.path, content: file.content }))
      : [];
    return [...direct, ...parsed];
  });

  const expectedPaths = (script.files || [])
    .map(file => String(file?.path || '').trim())
    .filter(Boolean);

  if (expectedPaths.length === 0) {
    const first = sources.find(list => list.length > 0) || [];
    const seen = new Set<string>();
    return {
      files: first.filter(file => !seen.has(normalizePath(file.path)) && Boolean(seen.add(normalizePath(file.path)))),
      missingPaths: [],
    };
  }

  const files: MigrationFile[] = [];
  const missingPaths: string[] = [];
  expectedPaths.forEach(path => {
    let found: MigrationFile | undefined;
    for (const list of sources) {
      found = list.find(file => normalizePath(file.path) === normalizePath(path));
      if (found) break;
    }
    if (!found) {
      // Fall back to a unique file-name match (paths may differ between copies).
      for (const list of sources) {
        const matches = list.filter(file => baseName(file.path) === baseName(path));
        if (matches.length === 1) { found = matches[0]; break; }
      }
    }
    if (found) files.push({ path, content: found.content });
    else missingPaths.push(path);
  });

  // The stored path list can be stale (e.g. generic names such as file_1.ts
  // from an earlier parse). If none of it resolves but another copy holds
  // real files, that copy is the suite.
  if (files.length === 0) {
    const fallback = sources.find(list => list.length > 0);
    if (fallback) {
      const seen = new Set<string>();
      return {
        files: fallback.filter(file => !seen.has(normalizePath(file.path)) && Boolean(seen.add(normalizePath(file.path)))),
        missingPaths: [],
      };
    }
  }
  return { files, missingPaths };
};

// ---------------------------------------------------------------------------
// Converted-file output parsing
// ---------------------------------------------------------------------------

/**
 * Parses the conversion output format:
 *
 *   ### `path/to/file.ext`
 *   ```lang
 *   ...complete file content...
 *   ```
 *   ### NOTES
 *   - ...
 *   ### UNSUPPORTED
 *   - ...
 *
 * Source code is never embedded in JSON, so quotes and backslashes in code
 * cannot break the response.
 */
export const parseMigrationMarkdown = (text: string): { files: MigrationFile[]; notes: string[]; unsupported: string[] } => {
  const source = String(text || '').replace(/\r\n/g, '\n');
  const files: MigrationFile[] = [];
  const fileRe = /^#{2,4}\s*`([^`\n]+)`[^\n]*\n```[^\n]*\n([\s\S]*?)\n```[ \t]*$/gm;
  let match: RegExpExecArray | null;
  while ((match = fileRe.exec(source)) !== null) {
    const path = match[1].trim().replace(/\\/g, '/');
    if (path && match[2].trim()) files.push({ path, content: match[2] });
  }
  const listAfter = (heading: string): string[] => {
    const section = source.match(new RegExp(`^#{2,4}\\s*${heading}\\s*\\n([\\s\\S]*?)(?=^#{2,4}\\s|$(?![\\s\\S]))`, 'mi'));
    if (!section) return [];
    return section[1].split('\n')
      .map(line => line.replace(/^\s*[-*•]\s*/, '').trim())
      .filter(line => line && !/^none\.?$/i.test(line) && !line.startsWith('```'));
  };
  return { files, notes: listAfter('NOTES'), unsupported: listAfter('UNSUPPORTED') };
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
