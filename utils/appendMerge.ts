import { isTestFile, validateGeneratedSuite, type SuiteFile } from './scriptSuiteValidator';

/**
 * Merging the AI's "append" output into an existing script suite.
 *
 * The previous merge replaced any existing file with the same file name. When
 * the AI returned e.g. tests/login.spec.ts holding only the new tests, every
 * script already in that file was lost ("few test case scripts were missing
 * after appending"). Here a returned test file only replaces the stored one
 * when it still declares all of the stored file's tests; otherwise it is added
 * as a new file next to it.
 */

const normalizePath = (path: string) => String(path || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
const key = (path: string) => normalizePath(path).toLowerCase();
const baseName = (path: string) => key(path).split('/').pop() || key(path);

/** Names of the tests declared in a file (test titles, test methods, scenarios). */
export const declaredTestNames = (content: string): string[] => {
  const names = new Set<string>();
  const text = String(content || '');
  const patterns = [
    /\b(?:test|it|specify)(?:\.(?:only|skip|fixme|fail|slow))?\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/g, // Playwright / Jest / Mocha / Cypress
    /^\s*Scenario(?: Outline)?:\s*(.+)$/gm,                                                         // Gherkin
    /\bdef\s+(test_\w+)\s*\(/g,                                                                      // pytest
    /@Test[^\n]*\n(?:\s*@[^\n]*\n)*\s*(?:public\s+|private\s+|protected\s+)?(?:async\s+)?(?:void|Task)\s+(\w+)\s*\(/g // Java / C#
  ];
  patterns.forEach(pattern => {
    for (const match of text.matchAll(pattern)) {
      const name = (match[2] ?? match[1] ?? '').trim();
      if (name) names.add(name.toLowerCase().replace(/\s+/g, ' '));
    }
  });
  return Array.from(names);
};

const keepsAllTests = (existing: string, incoming: string): boolean => {
  const before = declaredTestNames(existing);
  if (before.length === 0) return true;
  const after = new Set(declaredTestNames(incoming));
  return before.every(name => after.has(name));
};

const uniqueVariantPath = (path: string, taken: Set<string>): string => {
  const normalized = normalizePath(path);
  const match = normalized.match(/^(.*\/)?([^/]+?)((?:\.(?:spec|test|cy|steps))?\.[^./]+)$/i);
  const [folder, name, extension] = match ? [match[1] || '', match[2], match[3]] : ['', normalized, ''];
  for (let index = 2; ; index++) {
    const candidate = `${folder}${name}_appended${index === 2 ? '' : `_${index - 1}`}${extension}`;
    if (!taken.has(key(candidate))) return candidate;
  }
};

export interface AppendMergeResult<T extends SuiteFile> {
  files: T[];
  /** Paths written or added by this append. */
  changedPaths: string[];
}

export const mergeAppendedFiles = <T extends SuiteFile>(existing: T[], incoming: SuiteFile[]): AppendMergeResult<T> => {
  const files: T[] = existing.map(file => ({ ...file }));
  const changedPaths: string[] = [];
  const taken = new Set(files.map(file => key(file.path)));

  for (const file of incoming) {
    if (!file?.path || typeof file.content !== 'string') continue;
    // Exact path first; a bare file name only when it identifies one stored file.
    let index = files.findIndex(stored => key(stored.path) === key(file.path));
    if (index < 0 && !normalizePath(file.path).includes('/')) {
      const sameName = files.map((stored, i) => (baseName(stored.path) === baseName(file.path) ? i : -1)).filter(i => i >= 0);
      if (sameName.length === 1) index = sameName[0];
    }

    if (index >= 0) {
      const stored = files[index];
      const isJavaLike = /\.(java|cs)$/i.test(stored.path);
      if (isTestFile(stored.path) && !keepsAllTests(stored.content, file.content)) {
        // Would drop existing tests: keep the stored file, add the new one beside it.
        let path = uniqueVariantPath(stored.path, taken);
        let content = file.content;
        if (isJavaLike) {
          const oldClass = (stored.path.split('/').pop() || '').replace(/\.(java|cs)$/i, '');
          const newClass = (path.split('/').pop() || '').replace(/\.(java|cs)$/i, '');
          if (/^\w+$/.test(oldClass)) content = content.replace(new RegExp(`\\b${oldClass}\\b`, 'g'), newClass);
        }
        files.push({ ...stored, path, content });
        taken.add(key(path));
        changedPaths.push(path);
        continue;
      }
      files[index] = { ...stored, content: file.content };
      changedPaths.push(stored.path);
      continue;
    }

    const path = normalizePath(file.path);
    files.push({ path, content: file.content } as T);
    taken.add(key(path));
    changedPaths.push(path);
  }
  return { files, changedPaths };
};

/** Test cases (by testCaseId or id) that still have no implemented test in the suite. */
export const casesWithoutTests = <C extends { id?: string; testCaseId?: string }>(
  files: SuiteFile[],
  cases: C[],
  options: { language?: string; tool?: string; isBdd?: boolean } = {}
): C[] => cases.filter(testCase => {
  const id = String(testCase.testCaseId || testCase.id || '').trim();
  if (!id) return false;
  return validateGeneratedSuite(files, { language: options.language || '', tool: options.tool || '', isBdd: options.isBdd, testCaseIds: [id] })
    .some(issue => issue.message.endsWith('has no implemented test.'));
});
