/**
 * Static validation for AI-generated automation suites (Script Generator).
 *
 * The checks are deliberately conservative: each one flags only problems that
 * would make a suite incomplete or fail to compile/run (placeholders, missing
 * tests, missing assertions, unresolved relative imports, missing exports,
 * page-object methods that do not exist, invalid JSON). Issues are fed back to
 * the AI for a targeted repair before a script is ever shown to the user.
 */

export interface SuiteFile {
  path: string;
  content: string;
}

export interface SuiteIssue {
  path: string;
  message: string;
}

export interface SuiteValidationOptions {
  language: string;
  tool: string;
  /** Test case IDs that must each have their own executable test. */
  testCaseIds?: string[];
  isBdd?: boolean;
}

const normalize = (path: string) => String(path || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
const extOf = (path: string) => (normalize(path).split('.').pop() || '').toLowerCase();
const dirOf = (path: string) => {
  const parts = normalize(path).split('/');
  parts.pop();
  return parts.join('/');
};

const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'cs', 'feature']);

/** Test/spec/step files, as opposed to page objects, helpers and config. */
export const isTestFile = (path: string): boolean => {
  const p = normalize(path).toLowerCase();
  const name = p.split('/').pop() || '';
  if (/^base[_.-]?tests?\./.test(name)) return false;
  return /\.(spec|test|cy)\.[cm]?[jt]sx?$/.test(name) ||
    /^test_.*\.py$/.test(name) || /_test\.py$/.test(name) ||
    /(test|tests)\.java$/.test(name) && !/basetest\.java$/.test(name) ||
    /tests?\.cs$/.test(name) && !/basetest\.cs$/.test(name) ||
    name.endsWith('.feature');
};

const isStepDefinitionFile = (path: string) => /(step|steps|stepdefinitions?)[^/]*\.[a-z]+$/i.test(normalize(path)) || /(^|\/)steps?\//i.test(normalize(path));

/** Lines of code with comments removed (good enough for detection purposes). */
const codeLines = (content: string, ext: string): string[] => {
  const hashComment = ext === 'py' || ext === 'feature' || ext === 'yml' || ext === 'yaml';
  let text = content;
  if (!hashComment) text = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return text.split(/\r?\n/).filter(line => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (hashComment && trimmed.startsWith('#')) return false;
    if (!hashComment && trimmed.startsWith('//')) return false;
    return true;
  });
};

// These words are normal in test titles and page texts ("same as previous
// password"), so they only count inside comments.
const COMMENT_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:TODO|FIXME|TBD)\b/, label: 'TODO/FIXME placeholder' },
  { re: /\bimplement(?:ation)?\s+(?:the\s+)?(?:remaining|rest|steps?|logic|here|later|this)\b/i, label: '"implement ..." placeholder' },
  { re: /\b(?:add|write)\s+(?:more|your|remaining|additional)\s+(?:tests?|steps?|assertions?|code|logic)\b/i, label: '"add more ..." placeholder' },
  { re: /\b(?:similar|same)\s+(?:as|to)\s+(?:above|previous)\b|\bfollow\s+(?:the\s+)?(?:same|similar)\s+pattern\b|\brepeat\s+(?:for|the\s+same)\b/i, label: 'omitted code ("same as above")' },
];

const commentText = (content: string): string =>
  (content.match(/\/\*[\s\S]*?\*\/|^\s*#.*$|(?:^|[\s;{}])\/\/.*$/gm) || []).join('\n');

const PLACEHOLDER_PATTERNS: Array<{ re: RegExp; label: string }> = [
  // Real pages say "Enter your password", and TypeScript has Promise<Locator>.
  { re: /\byour[-_ ]?(?:selector|locator|xpath)\b|\byour[-_](?:element|url|password|username)\b|(?:^|[^\w])<\s*(?:selector|locator|xpath|url)\s*>|\bREPLACE_?ME\b|\bplaceholder[-_](?:selector|locator|value)\b/i, label: 'placeholder locator/value' },
  { re: /throw\s+new\s+(?:Error|NotImplementedError|UnsupportedOperationException)\(\s*['"`]?\s*(?:not\s+implemented|todo)/i, label: 'not-implemented stub' },
  { re: /raise\s+NotImplementedError/, label: 'not-implemented stub' },
  { re: /\[(?:trimmed|truncated) for Firestore\]|content preserved in local storage|\[trimmed in Firestore recovery copy\]/i, label: 'truncated storage marker' },
];

/** Removes comments, strings and regular expressions in one pass, so a URL in a string is not read as a comment. */
const withoutLiterals = (content: string): string => content.replace(
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|([(,=:;!&|?{}[]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//g,
  (_, beforeRegex) => beforeRegex || ' ');

const ELLIPSIS_STATEMENT = /^\s*(?:\.\.\.|…)\s*;?\s*$|^\s*(?:\/\/|#)\s*\.\.\.\s*$/;

const ASSERTION_PATTERN = /\b(?:expect|should)\s*\(|\b(?:expect|should|assert|check)[A-Z_]\w*\s*\(|\bassert(?:That|Equals|True|False|NotNull|Null|Contains)?\b|\bAssert\.|\.should\s*\(|\bverify\w*\s*\(|\bAssertions\.|\bsoftAssert\.|\bpytest\.raises\b/;

/** Declared test blocks per language, used to check that each test case has its own test. */
const testDeclarationLines = (content: string, ext: string): string[] => {
  const lines = content.split(/\r?\n/);
  if (ext === 'py') return lines.filter(line => /^\s*(?:async\s+)?def\s+test_/.test(line) || /@pytest\.mark|@allure\.(?:title|id)/.test(line));
  if (ext === 'java' || ext === 'cs') return lines.filter(line => /@(?:Test|DisplayName|Description)\b|\[(?:Test|TestCase|Fact)\b|\bvoid\s+\w+\s*\(/.test(line));
  if (ext === 'feature') return lines.filter(line => /^\s*(?:Scenario(?: Outline)?|Example)\s*:/.test(line) || /^\s*@/.test(line));
  return lines.filter(line => /\b(?:test|it|test\.only|describe|Scenario)\s*\(/.test(line) || /\btest\.(?:describe|step)\s*\(/.test(line));
};

const JS_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.js'];

const resolveRelative = (fromPath: string, spec: string): string => {
  const parts = (dirOf(fromPath) ? dirOf(fromPath).split('/') : []);
  spec.split('/').forEach(segment => {
    if (segment === '.' || segment === '') return;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  });
  return parts.join('/');
};

const exportsName = (content: string, name: string): boolean => {
  if (/export\s*\*/.test(content)) return true;
  const escaped = name.replace(/[$]/g, '\\$');
  return new RegExp(`export\\s+(?:default\\s+)?(?:abstract\\s+)?(?:class|const|let|var|function|async\\s+function|interface|type|enum)\\s+${escaped}\\b`).test(content) ||
    new RegExp(`export\\s*\\{[^}]*\\b${escaped}\\b[^}]*\\}`).test(content) ||
    new RegExp(`(?:module\\.)?exports\\.${escaped}\\b|module\\.exports\\s*=\\s*\\{[^}]*\\b${escaped}\\b|module\\.exports\\s*=\\s*${escaped}\\b`).test(content);
};

const defineMethodPatterns = (name: string): RegExp[] => [
  // TS/JS class methods, arrow properties and getters
  new RegExp(`(?:^|\\s)(?:public\\s+|private\\s+|protected\\s+|static\\s+|readonly\\s+|override\\s+)*(?:async\\s+)?(?:get\\s+)?${name}\\s*(?:<[^>]*>)?\\s*\\(`, 'm'),
  new RegExp(`\\b${name}\\s*[:=]\\s*(?:async\\s*)?(?:\\([^)]*\\)|\\w+)\\s*=>`),
  // Python
  new RegExp(`\\bdef\\s+${name}\\s*\\(`),
  // Java / C#
  new RegExp(`\\b[\\w<>\\[\\],]+\\s+${name}\\s*\\([^;]*\\)\\s*(?:throws\\s+[\\w., ]+)?\\s*\\{`),
];

/**
 * Validates a generated suite. Returns an empty list when nothing blocking was found.
 */
export const validateGeneratedSuite = (rawFiles: SuiteFile[], options: SuiteValidationOptions): SuiteIssue[] => {
  const files = rawFiles
    .filter(file => file && file.path)
    .map(file => ({ path: normalize(file.path), content: String(file.content ?? '') }));
  const issues: SuiteIssue[] = [];
  const add = (path: string, message: string) => {
    if (!issues.some(issue => issue.path === path && issue.message === message)) issues.push({ path, message });
  };
  const byPath = new Map(files.map(file => [file.path.toLowerCase(), file]));

  if (files.length === 0) {
    add('(suite)', 'No files were generated.');
    return issues;
  }

  const testFiles = files.filter(file => isTestFile(file.path));
  if (testFiles.length === 0) add('(suite)', 'No test/spec files were generated.');
  if (options.isBdd) {
    if (!files.some(file => extOf(file.path) === 'feature')) add('(suite)', 'BDD suite has no .feature file.');
    if (!files.some(file => isStepDefinitionFile(file.path) && extOf(file.path) !== 'feature')) add('(suite)', 'BDD suite has no step definition file.');
  }

  files.forEach(file => {
    const ext = extOf(file.path);
    const trimmed = file.content.trim();

    if (ext === 'json') {
      // tsconfig files may contain comments and trailing commas.
      if (/(^|\/)(?:ts|js)config[^/]*\.json$/i.test(file.path)) return;
      try { JSON.parse(trimmed); } catch { add(file.path, 'Invalid JSON.'); }
      return;
    }
    if (!CODE_EXTENSIONS.has(ext)) return;

    if (trimmed.length < 25 && !file.path.endsWith('__init__.py')) add(file.path, 'File is empty or incomplete.');
    const comments = commentText(file.content);
    COMMENT_PATTERNS.forEach(({ re, label }) => {
      if (re.test(comments)) add(file.path, `Contains ${label}.`);
    });
    PLACEHOLDER_PATTERNS.forEach(({ re, label }) => {
      // Gherkin Scenario Outlines legitimately use <param> placeholders.
      if (ext === 'feature' && label === 'placeholder locator/value') return;
      if (re.test(file.content)) add(file.path, `Contains ${label}.`);
    });
    if (file.content.split(/\r?\n/).some(line => ELLIPSIS_STATEMENT.test(line))) add(file.path, 'Contains elided code ("...").');

    // Unbalanced braces usually mean the output was cut off mid-file.
    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'java', 'cs'].includes(ext)) {
      const stripped = withoutLiterals(file.content);
      const opens = (stripped.match(/\{/g) || []).length;
      const closes = (stripped.match(/\}/g) || []).length;
      if (opens !== closes) add(file.path, `Unbalanced braces (${opens} "{" vs ${closes} "}"); the file looks truncated.`);
    }
  });

  // Each test file must assert something (features assert via their step definitions).
  testFiles.forEach(file => {
    if (extOf(file.path) === 'feature') return;
    if (!ASSERTION_PATTERN.test(codeLines(file.content, extOf(file.path)).join('\n'))) {
      add(file.path, 'Test file contains no assertions.');
    }
  });
  if (options.isBdd) {
    const stepFiles = files.filter(file => isStepDefinitionFile(file.path) && extOf(file.path) !== 'feature');
    if (stepFiles.length > 0 && !stepFiles.some(file => ASSERTION_PATTERN.test(file.content))) {
      add('(suite)', 'Step definitions contain no assertions for the expected results.');
    }
  }

  // Every selected test case must have its own declared test (not just a comment).
  if (options.testCaseIds?.length) {
    const declared = testFiles.concat(files.filter(file => isStepDefinitionFile(file.path)))
      .map(file => testDeclarationLines(file.content, extOf(file.path)).join('\n').toLowerCase())
      .join('\n');
    const anyCode = files.map(file => codeLines(file.content, extOf(file.path)).join('\n').toLowerCase()).join('\n');
    options.testCaseIds.forEach(id => {
      const key = String(id || '').trim().toLowerCase();
      if (!key) return;
      // TC-01 may be written tc_01 or TC01 in a method name, and is not TC-011.
      const parts = key.split(/[^a-z0-9]+/).filter(Boolean);
      const pattern = parts.length ? new RegExp(`(?:^|[^0-9])${parts.join('[^a-z0-9]{0,3}')}(?![0-9])`) : null;
      const isIn = (text: string) => pattern ? pattern.test(text) : text.includes(key);
      if (!isIn(declared) && !isIn(anyCode)) add('(suite)', `Test case ${id} has no implemented test.`);
    });
  }

  // TS/JS: relative imports must resolve and named imports must be exported.
  files.filter(file => ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(extOf(file.path))).forEach(file => {
    // The import clause may not contain quotes, so a match can never run from
    // one import statement into the next.
    const importRe = /import\s+(?:type\s+)?([^'"`;]*?)\s+from\s+['"](\.{1,2}\/[^'"]+)['"]|require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(file.content)) !== null) {
      const spec = match[2] || match[3];
      const base = resolveRelative(file.path, spec);
      const target = JS_EXTENSIONS.map(suffix => byPath.get(`${base}${suffix}`.toLowerCase())).find(Boolean);
      if (!target) {
        add(file.path, `Import "${spec}" does not resolve to a generated file.`);
        continue;
      }
      const clause = (match[1] || '').trim();
      const named = clause.match(/\{([^}]*)\}/);
      if (named && extOf(target.path) !== 'json') {
        named[1].split(',').map(part => part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim()).filter(Boolean).forEach(name => {
          if (!exportsName(target.content, name)) add(file.path, `"${name}" is imported from "${spec}" but not exported there.`);
        });
      }
      const defaultName = clause.replace(/\{[^}]*\}/, '').replace(/,/g, '').trim();
      if (defaultName && !defaultName.startsWith('*') && extOf(target.path) !== 'json' && !/export\s+default\b|module\.exports\s*=/.test(target.content)) {
        add(file.path, `Default import "${defaultName}" from "${spec}" but that file has no default export.`);
      }
    }
  });

  // Python: imports from packages that exist in the suite must resolve.
  const pyFiles = files.filter(file => extOf(file.path) === 'py');
  const topLevelDirs = new Set(files.map(file => file.path.split('/')[0]).filter(segment => !segment.includes('.')));
  pyFiles.forEach(file => {
    const re = /^\s*from\s+([\w.]+)\s+import\s+([\w, ()]+)/gm;
    let match: RegExpExecArray | null;
    while ((match = re.exec(file.content)) !== null) {
      const modulePath = match[1];
      if (!topLevelDirs.has(modulePath.split('.')[0])) continue;
      const asFile = `${modulePath.replace(/\./g, '/')}.py`.toLowerCase();
      const asPackage = `${modulePath.replace(/\./g, '/')}/__init__.py`.toLowerCase();
      const target = byPath.get(asFile) || byPath.get(asPackage);
      const isPackageDir = files.some(other => other.path.toLowerCase().startsWith(`${modulePath.replace(/\./g, '/').toLowerCase()}/`));
      if (!target && !isPackageDir) {
        add(file.path, `Import "from ${modulePath}" does not resolve to a generated file.`);
        continue;
      }
      if (target) {
        match[2].replace(/[()]/g, '').split(',').map(name => name.trim().split(/\s+as\s+/)[0]).filter(Boolean).forEach(name => {
          if (!new RegExp(`^\\s*(?:class|def|async\\s+def)\\s+${name}\\b|^\\s*${name}\\s*[:=]|^\\s*from\\s+.+\\s+import\\s+.*\\b${name}\\b|^\\s*import\\s+.*\\b${name}\\b`, 'm').test(target.content)) {
            add(file.path, `"${name}" is imported from "${modulePath}" but not defined there.`);
          }
        });
      }
    }
  });

  // Java: imports of classes from packages declared in the suite must exist.
  const javaFiles = files.filter(file => extOf(file.path) === 'java');
  const javaClasses = new Map<string, string>();
  javaFiles.forEach(file => {
    const pkg = file.content.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] || '';
    const cls = file.content.match(/\b(?:class|interface|enum)\s+(\w+)/)?.[1];
    if (cls) javaClasses.set(pkg ? `${pkg}.${cls}` : cls, file.path);
  });
  const javaPackages = new Set(Array.from(javaClasses.keys()).map(name => name.split('.').slice(0, -1).join('.')).filter(Boolean));
  javaFiles.forEach(file => {
    const re = /^\s*import\s+(?:static\s+)?([\w.]+)\s*;/gm;
    let match: RegExpExecArray | null;
    while ((match = re.exec(file.content)) !== null) {
      const imported = match[1];
      const pkg = imported.split('.').slice(0, -1).join('.');
      if (!javaPackages.has(pkg)) continue;
      if (!javaClasses.has(imported) && !javaClasses.has(pkg)) add(file.path, `Import "${imported}" does not match any generated class.`);
    }
  });

  // Page-object method calls: methods called on instances of suite classes must exist.
  const classFiles = new Map<string, SuiteFile>();
  files.forEach(file => {
    const re = /\bclass\s+(\w+)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(file.content)) !== null) classFiles.set(match[1], file);
  });
  /** Code of a class and its parents; null when a parent comes from a library. */
  const classChain = (className: string, seen = new Set<string>()): string[] | null => {
    if (seen.has(className)) return [];
    seen.add(className);
    const file = classFiles.get(className);
    if (!file) return className === 'object' || className === 'ABC' ? [] : null;
    const parent = file.content.match(new RegExp(`class\\s+${className}\\s*(?:<[^>]*>)?\\s*(?:extends\\s+(\\w+)|\\((\\w+)\\))`));
    const parentName = parent?.[1] || parent?.[2];
    const parents = parentName ? classChain(parentName, seen) : [];
    return parents && [file.content, ...parents];
  };
  files.forEach(file => {
    const ext = extOf(file.path);
    if (!['ts', 'tsx', 'js', 'jsx', 'py', 'java', 'cs'].includes(ext)) return;
    // One file may use the same variable name for different pages.
    const instances = new Map<string, Set<string>>();
    const newRe = ext === 'py'
      ? /\b(?:self\.)?(\w+)\s*=\s*([A-Z]\w*)\s*\(/g
      : /\b(?:const|let|var|final\s+\w+|[A-Z]\w*)?\s*(\w+)\s*(?::\s*\w+)?\s*=\s*new\s+([A-Z]\w*)\s*\(/g;
    let match: RegExpExecArray | null;
    while ((match = newRe.exec(file.content)) !== null) {
      if (classFiles.has(match[2])) instances.set(match[1], (instances.get(match[1]) || new Set<string>()).add(match[2]));
    }
    instances.forEach((classNames, variable) => {
      const chains = Array.from(classNames, name => classChain(name));
      if (chains.includes(null)) return;
      const chain = chains.flat().join('\n');
      const className = Array.from(classNames).join('/');
      const callRe = new RegExp(`\\b(?:self\\.|this\\.)?${variable}\\.(\\w+)\\s*\\(`, 'g');
      let call: RegExpExecArray | null;
      const reported = new Set<string>();
      while ((call = callRe.exec(file.content)) !== null) {
        const method = call[1];
        if (reported.has(method)) continue;
        if (!defineMethodPatterns(method).some(re => re.test(chain))) {
          reported.add(method);
          add(file.path, `Calls ${className}.${method}() but ${className} does not define it.`);
        }
      }
    });
  });

  return issues;
};

export const formatSuiteIssues = (issues: SuiteIssue[]): string =>
  issues.map(issue => `- ${issue.path}: ${issue.message}`).join('\n');
