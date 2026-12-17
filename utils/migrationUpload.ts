import type { MigrationFile, MigrationStack } from './scriptMigration';

/** A file offered for migration: picked directly, from a folder, or inside a zip. */
export interface UploadEntry {
  path: string;
  read: () => Promise<ArrayBuffer>;
}

export interface UploadResult {
  files: MigrationFile[];
  /** Name of the single top folder that was removed from every path, if any. */
  rootFolder: string;
  /** Files a suite may need that cannot be converted (Excel, images, empty...). */
  skipped: string[];
}

// Never part of a suite's own code.
const ALWAYS_IGNORED = /(^|\/)(node_modules|\.git|\.svn|\.idea|\.vscode|\.gradle|__pycache__|\.venv|venv|__MACOSX|allure-results|allure-report|playwright-report|test-results|test-output|surefire-reports|coverage)\//i;
// Usually build output, but some projects keep real scripts in these folders.
const BUILD_OUTPUT = /(^|\/)(dist|build|target|bin|obj)\//i;
// Generated and very large; would use up the migration size limit.
const LOCK_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock)$/i;
const BINARY_FILE = /\.(png|jpe?g|gif|webp|bmp|ico|svg|zip|rar|7z|gz|tar|jar|war|class|pyc|exe|dll|pdb|so|pdf|docx?|xlsx?|pptx?|mp3|mp4|mov|avi|webm|woff2?|ttf|eot)$/i;

/**
 * Files a test run or the computer produced (reports, logs, results). They are
 * listed but not selected, because they hold no test code and can be very large.
 */
export const isGeneratedFile = (file: MigrationFile): boolean => {
  if (/\.(log|html?|css|map|tmp|bak|lst|iml)$|\.min\.js$|(^|\/)(testng-results|testng-failed|TEST-[^/]+)\.xml$/i.test(file.path)) return true;
  // Cucumber and other JSON results, whatever the file is called.
  if (/\.(json|ndjson)$/i.test(file.path)) {
    const start = file.content.slice(0, 20_000);
    return /"(duration|embeddings|result)"\s*:/.test(start) && /"(steps|elements|suites|stats)"\s*:/.test(start);
  }
  return false;
};

const cleanPath = (path: string) => String(path || '').replace(/\\/g, '/').replace(/^\.?\/+/, '');
const baseName = (path: string) => path.split('/').pop() || path;

/** Reads UTF-8 and UTF-16 (common for files saved on Windows). Null when not text. */
export const decodeText = (buffer: ArrayBuffer): string | null => {
  const bytes = new Uint8Array(buffer);
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding).decode(bytes);
  return text.includes('\u0000') ? null : text;
};

/** Turns picked files into readable source files with paths relative to the suite folder. */
export const readUploadEntries = async (input: UploadEntry[]): Promise<UploadResult> => {
  const entries = input.map(entry => ({ ...entry, path: cleanPath(entry.path) }))
    .filter(entry => entry.path && !entry.path.startsWith('__MACOSX/'));

  // The top folder's own name must not decide whether its files are ignored.
  const tops = new Set(entries.map(entry => (entry.path.includes('/') ? entry.path.split('/')[0] : '')));
  const rootFolder = tops.size === 1 ? Array.from(tops)[0] : '';
  const relative = entries.map(entry => ({ ...entry, path: rootFolder ? entry.path.slice(rootFolder.length + 1) : entry.path }));

  const allowed = relative.filter(entry => {
    const name = baseName(entry.path);
    if (ALWAYS_IGNORED.test(entry.path) || LOCK_FILE.test(entry.path)) return false;
    // Hidden files are skipped except environment files the suite reads.
    return !name.startsWith('.') || name === '.env' || name === '.env.example';
  });
  const isConvertible = (entry: UploadEntry) => !BINARY_FILE.test(entry.path);
  const withoutBuildOutput = allowed.filter(entry => !BUILD_OUTPUT.test(entry.path));
  const candidates = withoutBuildOutput.some(isConvertible) ? withoutBuildOutput : allowed;

  const files: MigrationFile[] = [];
  const skipped: string[] = [];
  await Promise.all(candidates.map(async (entry, index) => {
    if (!isConvertible(entry)) { skipped.push(entry.path); return; }
    try {
      const content = decodeText(await entry.read());
      if (content && content.trim()) files[index] = { path: entry.path, content };
      else skipped.push(entry.path);
    } catch {
      skipped.push(entry.path);
    }
  }));
  return { files: files.filter(Boolean), rootFolder, skipped: skipped.sort() };
};

/** Expands zip files into their entries; every other entry is kept as it is. */
export const expandZipEntries = async (entries: UploadEntry[]): Promise<UploadEntry[]> => {
  const expanded: UploadEntry[] = [];
  for (const entry of entries) {
    if (!/\.zip$/i.test(entry.path)) { expanded.push(entry); continue; }
    const { default: JSZip } = await import('jszip');
    let zip: InstanceType<typeof JSZip>;
    try {
      zip = await JSZip.loadAsync(await entry.read());
    } catch {
      throw new Error(`${baseName(cleanPath(entry.path))} could not be opened. It may be damaged or password protected.`);
    }
    Object.values(zip.files).forEach(file => {
      if (!file.dir) expanded.push({ path: file.name, read: () => file.async('arraybuffer') });
    });
  }
  return expanded;
};

const LANGUAGE_BY_EXTENSION: Record<string, string> = { java: 'Java', py: 'Python', ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', cs: 'C#' };

// Most specific first: WebdriverIO and Protractor code also mentions selenium.
const FRAMEWORK_MARKERS: Array<[string, RegExp]> = [
  ['Playwright', /@playwright\/test|playwright\.sync_api|playwright\.async_api|com\.microsoft\.playwright|Microsoft\.Playwright|from ['"]playwright|require\(['"]playwright/],
  ['Cypress', /\bcy\.(visit|get|contains|request|intercept)\b|defineConfig\s*\(\s*\{\s*e2e|from ['"]cypress['"]/],
  ['Puppeteer', /['"]puppeteer(-core)?['"]/],
  ['WebdriverIO', /@wdio\/|['"]webdriverio['"]/],
  ['Protractor', /['"]protractor['"]/],
  ['TestCafe', /['"]testcafe['"]/],
  ['Robot Framework', /^\*{3}\s*(Settings|Test Cases|Keywords)\s*\*{3}/im],
  ['Selenium', /org\.openqa\.selenium|selenium-webdriver|from selenium|import selenium|OpenQA\.Selenium/],
];

/** Detects the uploaded suite's framework and language, where the code shows them. */
export const detectSourceStack = (files: MigrationFile[]): Partial<MigrationStack> => {
  const languages: Record<string, number> = {};
  files.forEach(file => {
    const language = LANGUAGE_BY_EXTENSION[(file.path.split('.').pop() || '').toLowerCase()];
    if (language) languages[language] = (languages[language] || 0) + 1;
  });
  const language = Object.entries(languages).sort((a, b) => b[1] - a[1])[0]?.[0];

  const counts = FRAMEWORK_MARKERS.map(([tool, marker]) => ({ tool, count: files.filter(file => marker.test(file.content)).length }));
  const best = counts.reduce((top, item) => (item.count > top.count ? item : top), { tool: '', count: 0 }).tool;
  if (!best) return { language };
  const isBdd = files.some(file => /\.feature$/i.test(file.path));
  return { language, tool: isBdd && ['Playwright', 'Selenium', 'Cypress'].includes(best) ? `${best} (BDD/Cucumber)` : best };
};
