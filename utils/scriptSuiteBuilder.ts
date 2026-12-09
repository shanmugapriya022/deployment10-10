import { SuiteFile, SuiteIssue, formatSuiteIssues, isTestFile, validateGeneratedSuite } from './scriptSuiteValidator';

/**
 * Builds one automation suite from many small AI requests.
 *
 * The first batch creates the framework; later batches run in parallel and
 * extend it. A failed batch never discards finished ones: its test cases are
 * returned in `missingCases` so the user can generate them again.
 */

export interface ScriptSuiteOptions {
  cases: any[];
  config: { tool: string; language: string };
  context: any;
  /** One AI request. Returns the generated files as markdown. */
  request: (cases: any[], context: any) => Promise<string>;
  parse: (code: string) => SuiteFile[];
  onProgress?: (finishedCases: number, totalCases: number) => void;
  /** No new AI request starts after this time. */
  timeLimitMs?: number;
  /** Waits between retries after a rate limit (injectable for tests). */
  sleep?: (ms: number) => Promise<void>;
}

export interface ScriptSuiteResult {
  code: string;
  missingCases: any[];
  /** Problems the AI could not repair; the user should review these files. */
  issues: SuiteIssue[];
}

interface Batch {
  number: number;
  cases: any[];
  failures: number;
  conflicts: number;
}

const BATCH_SIZE = 3;
// Large selections (e.g. 90 cases) use bigger batches: 30 requests of 3 cases
// plus their repairs did not fit in the time limit.
const LARGE_SUITE_CASES = 30;
const LARGE_BATCH_SIZE = 5;
// The server also limits AI requests for all users together.
const PARALLEL_BATCHES = 3;
const TIME_LIMIT_MS = 20 * 60 * 1000;
const MAX_TIME_LIMIT_MS = 45 * 60 * 1000;
const TIME_PER_BATCH_MS = 75 * 1000;
const MAX_REPAIR_CASES = 6;
// A rate limit is waited out instead of counted as a failed batch.
const MAX_RATE_LIMIT_WAITS = 12;
const MAX_RATE_LIMIT_PAUSE_MS = 60 * 1000;

const pathKey = (path: string) => path.toLowerCase();
const normalizePath = (path: string) => String(path || '').replace(/\\/g, '/').replace(/^\.\/+/, '');
const isProjectConfig = (path: string) =>
  /(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|\.env[^/]*|\.gitignore|readme[^/]*|requirements\.txt|pytest\.ini|pom\.xml|testng\.xml|[^/]+\.(config|conf)\.[cm]?[jt]s|[^/]+\.csproj)$/i.test(path);
const isMissingTestIssue = (issue: SuiteIssue) => issue.message.endsWith('has no implemented test.');
// Retrying cannot help when credits or access are the problem.
const isFinalError = (error: any) => /credit|403|permission|unauthori|payment|top up/i.test(String(error?.message || error));
/** The AI provider asked us to slow down; the request itself was fine. */
export const isRateLimitError = (error: any) => !isFinalError(error) &&
  /\b429\b|resource_exhausted|rate limit|quota|too many requests|high demand|overloaded|\b503\b|temporarily busy|try again in a (moment|few)/i.test(String(error?.message || error));

const toMarkdown = (suite: SuiteFile[]): string => suite.map(file => {
  const ext = (file.path.split('.').pop() || '').toLowerCase();
  const langTag = ext === 'py' ? 'python' : ext === 'ts' || ext === 'tsx' ? 'typescript' : ext === 'js' || ext === 'jsx' ? 'javascript' : ext === 'feature' ? 'gherkin' : ext;
  return `### \`${file.path}\`\n\`\`\`${langTag}\n${file.content}\n\`\`\``;
}).join('\n\n');

/** Framework files (pages, base classes, utils, config) that other batches reuse. */
const sharedFilesFor = (suite: SuiteFile[]): SuiteFile[] => {
  const priority = (file: SuiteFile) => Number(/page|base|util|helper|fixture|config/i.test(file.path));
  let budget = 120_000;
  return suite
    .filter(file => !isTestFile(file.path))
    .sort((a, b) => priority(b) - priority(a))
    .filter(file => {
      if (file.content.length > budget) return false;
      budget -= file.content.length;
      return true;
    });
};

export const buildScriptSuite = async (options: ScriptSuiteOptions): Promise<ScriptSuiteResult> => {
  const { config, context, request, onProgress } = options;
  const cases = Array.isArray(options.cases) ? options.cases : [];
  const batchSize = cases.length > LARGE_SUITE_CASES ? LARGE_BATCH_SIZE : BATCH_SIZE;
  const batchCount = Math.max(1, Math.ceil(cases.length / batchSize));
  const deadline = Date.now() + (options.timeLimitMs ?? Math.min(MAX_TIME_LIMIT_MS, Math.max(TIME_LIMIT_MS, batchCount * TIME_PER_BATCH_MS)));
  const sleep = options.sleep || ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const isBdd = /bdd|cucumber/i.test(String(config.tool || '')) || context?.isBdd === true || context?.generateBdd === true;
  const validationOptions = { language: config.language, tool: config.tool, isBdd };

  const ids = new Map<any, string>(cases.map((testCase, index) =>
    [testCase, String(testCase?.testCaseId || testCase?.id || `TC-${index + 1}`).trim()]));
  const idsIn = (file: SuiteFile) => Array.from(ids.values()).filter(id => file.content.toLowerCase().includes(id.toLowerCase()));
  const withoutTest = (files: SuiteFile[], list: any[]) => list.filter(testCase =>
    validateGeneratedSuite(files, { ...validationOptions, testCaseIds: [ids.get(testCase)!] }).some(isMissingTestIssue));
  const missingIssues = (list: any[]): SuiteIssue[] => list.map(testCase => ({ path: '(suite)', message: `Test case ${ids.get(testCase)} has no implemented test.` }));
  const parse = (code: string) => options.parse(code)
    .filter(file => file?.path && typeof file.content === 'string')
    .map(file => ({ path: normalizePath(file.path), content: file.content }));

  // Later output replaces earlier output for the same path. A new test file that
  // would replace another batch's tests is renamed instead.
  const merge = (suite: SuiteFile[], incoming: SuiteFile[], batchNumber?: number): SuiteFile[] => {
    const byPath = new Map(suite.map(file => [pathKey(file.path), file]));
    incoming.forEach(file => {
      let { path, content } = file;
      const existing = byPath.get(pathKey(path));
      if (batchNumber && existing && isTestFile(path) && !idsIn(existing).every(id => content.toLowerCase().includes(id.toLowerCase()))) {
        const [, folder, name, extension] = path.match(/^(.*\/)?([^/]+?)((?:\.(?:spec|test|cy))?\.[^./]+)$/i) || [];
        if (name) {
          const newName = `${name}_batch_${batchNumber}`;
          path = `${folder || ''}${newName}${extension}`;
          // Java and C# test classes are named after their file.
          if (/\.(java|cs)$/i.test(extension) && /^\w+$/.test(name)) content = content.replace(new RegExp(`\\b${name}\\b`, 'g'), newName);
        }
      }
      byPath.set(pathKey(path), { path, content });
    });
    return Array.from(byPath.values());
  };

  const askForRepair = async (repairCases: any[], files: SuiteFile[], issues: SuiteIssue[], batchNumber: number | string) =>
    parse(await request(repairCases, {
      ...context,
      batchNumber,
      totalBatches: batches.length,
      sharedFrameworkFiles: files,
      repairIssues: `${formatSuiteIssues(issues)}\nImplement a test case that has no test as its own complete test in a new spec file.`
    }));
  const casesForIssues = (files: SuiteFile[], issues: SuiteIssue[], missing: any[], candidates: any[]) => {
    const affected = new Set(issues.map(issue => pathKey(issue.path)));
    const related = new Set(files.filter(file => affected.has(pathKey(file.path))).flatMap(idsIn));
    return candidates.filter(testCase => missing.includes(testCase) || related.has(ids.get(testCase)!));
  };

  const batches: Batch[] = [];
  for (let start = 0; start < Math.max(cases.length, 1); start += batchSize) {
    batches.push({ number: batches.length + 1, cases: cases.slice(start, start + batchSize), failures: 0, conflicts: 0 });
  }

  let suite: SuiteFile[] = [];
  let queue = [...batches];
  const conflicted: Batch[] = [];
  const unfinished = new Set<any>(cases);
  // Cases of finished batches for which the AI still wrote no test.
  const skipped = new Set<any>();
  let failuresInARow = 0;
  let stopped = false;
  let lastError: any = null;
  let rateLimitWaits = 0;
  let pauseUntil = 0;
  // After a rate limit only one batch runs at a time.
  let parallelLimit = PARALLEL_BATCHES;
  const canContinue = () => !stopped && Date.now() < deadline;

  /** Returns false when another batch changed the same file meanwhile. */
  const runBatch = async (batch: Batch, parallel: boolean): Promise<boolean> => {
    const snapshot = suite;
    const shared = sharedFilesFor(snapshot);
    const batchContext = {
      ...context,
      batchNumber: batch.number,
      totalBatches: batches.length,
      ...(parallel ? { parallelBatch: true } : {}),
      ...(shared.length ? { sharedFrameworkFiles: shared } : {})
    };
    let files = parse(await request(batch.cases, batchContext));
    if (files.length === 0) throw new Error('The AI returned no script files. Please retry.');

    const check = () => {
      const paths = new Set(files.map(file => pathKey(file.path)));
      const missing = withoutTest(files, batch.cases);
      const issues = validateGeneratedSuite(merge(snapshot, files), validationOptions)
        .filter(issue => issue.path === '(suite)' || paths.has(pathKey(issue.path)));
      return { missing, issues: [...missingIssues(missing), ...issues] };
    };
    let result = check();
    if (result.issues.length > 0 && canContinue()) {
      try {
        const repairCases = casesForIssues(files, result.issues, result.missing, batch.cases);
        files = merge(files, await askForRepair(repairCases, merge(shared, files), result.issues, batch.number));
        result = check();
      } catch (error: any) {
        // The final check below tries these issues once more.
        console.warn('[ScriptGeneration] Batch repair failed:', error?.message || error);
      }
    }

    const current = new Map(suite.map(file => [pathKey(file.path), file.content]));
    const before = new Map(snapshot.map(file => [pathKey(file.path), file.content]));
    if (parallel) files = files.filter(file => !(isProjectConfig(file.path) && current.has(pathKey(file.path))));
    const hasConflict = files.some(file => {
      const key = pathKey(file.path);
      return !isTestFile(file.path) && current.has(key) && current.get(key) !== before.get(key) && current.get(key) !== file.content;
    });
    if (hasConflict) return false;

    suite = merge(suite, files, snapshot.length > 0 ? batch.number : undefined);
    batch.cases.forEach(testCase => unfinished.delete(testCase));
    result.missing.forEach(testCase => skipped.add(testCase));
    onProgress?.(cases.length - unfinished.size - skipped.size, cases.length);
    return true;
  };

  const runNext = async (parallel: boolean) => {
    const wait = pauseUntil - Date.now();
    if (wait > 0) await sleep(Math.min(wait, Math.max(0, deadline - Date.now())));
    if (!canContinue() || queue.length === 0) return;
    const batch = queue.shift()!;
    try {
      const finished = await runBatch(batch, parallel);
      failuresInARow = 0;
      if (!finished) (++batch.conflicts < 2 ? queue : conflicted).push(batch);
    } catch (error: any) {
      console.warn(`[ScriptGeneration] Batch ${batch.number} of ${batches.length} failed:`, error?.message || error);
      lastError = error;
      if (isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        // Too many requests at once: wait, slow down and retry the same batch.
        rateLimitWaits++;
        parallelLimit = 1;
        pauseUntil = Math.max(pauseUntil, Date.now() + Math.min(MAX_RATE_LIMIT_PAUSE_MS, 5000 * 2 ** Math.min(rateLimitWaits - 1, 4)));
        queue.unshift(batch);
        return;
      }
      failuresInARow++;
      if (++batch.failures < 2) queue.push(batch);
      // The AI service is down: keep what is finished instead of waiting longer.
      if (isFinalError(error) || failuresInARow >= (suite.length === 0 ? 2 : 4)) stopped = true;
    }
  };
  const runQueue = async (parallel: boolean, worker = 0) => {
    while (queue.length > 0 && canContinue() && worker < parallelLimit) await runNext(parallel);
  };

  // 1. The first finished batch creates the framework for all others.
  onProgress?.(0, cases.length);
  while (queue.length > 0 && suite.length === 0 && canContinue()) await runNext(false);
  // 2. The rest. Cucumber steps are shared by all features, so parallel batches
  // would define the same step twice; BDD batches stay one after another.
  const workers = isBdd ? 1 : Math.min(PARALLEL_BATCHES, queue.length);
  await Promise.all(Array.from({ length: workers }, (_, worker) => runQueue(workers > 1, worker)));
  queue = [...queue, ...conflicted];
  await runQueue(false);

  if (suite.length === 0) throw lastError || new Error('Script generation took too long. Please try again in a few minutes.');

  // 3. Check the whole suite and let the AI repair what is left (2 rounds).
  const check = () => {
    const missing = withoutTest(suite, Array.from(skipped));
    return { missing, issues: validateGeneratedSuite(suite, validationOptions) };
  };
  let result = check();
  for (let round = 0; round < 2 && canContinue() && result.issues.length + result.missing.length > 0; round++) {
    const missing = result.missing.slice(0, MAX_REPAIR_CASES);
    const affected = new Set(result.issues.map(issue => pathKey(issue.path)));
    const isSmall = suite.reduce((sum, file) => sum + file.content.length, 0) <= 150_000;
    const repairFiles = isSmall ? suite : suite.filter(file => affected.has(pathKey(file.path)) || !isTestFile(file.path));
    const previous = suite;
    try {
      const repairCases = casesForIssues(suite, result.issues, missing, cases);
      suite = merge(suite, await askForRepair(repairCases, repairFiles, [...missingIssues(missing), ...result.issues], 'repair'));
    } catch (error: any) {
      console.warn('[ScriptGeneration] Repair request failed:', error?.message || error);
      break;
    }
    const repaired = check();
    if (repaired.issues.length + repaired.missing.length > result.issues.length + result.missing.length) {
      suite = previous;
      break;
    }
    result = repaired;
  }

  return {
    code: toMarkdown(suite),
    missingCases: cases.filter(testCase => unfinished.has(testCase) || result.missing.includes(testCase)),
    issues: result.issues
  };
};
