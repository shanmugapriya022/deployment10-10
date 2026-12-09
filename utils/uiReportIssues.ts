/**
 * Keeps the App UI report and its annotated screenshots on one issue list.
 *
 * The AI lists issues in several places (issue table, contrast table, page
 * sections) and writes its own totals. `syncUiReportIssues` merges those into
 * one numbered list per page and rewrites the report from it;
 * `readSyncedUiIssues` reads that list back to draw the screenshots.
 */
export interface SyncedUiIssue {
  page: number;
  id: number;
  component: string;
  observation: string;
  expected: string;
  fix: string;
  severity: string;
}

export interface SyncedContrastIssue {
  page: number;
  id: number;
  element: string;
  foreground: string;
  background: string;
  ratio: string;
  requirement: string;
  status: string;
  recommendation: string;
}

type UiRow = Omit<SyncedUiIssue, 'id'>;
type ContrastRow = Omit<SyncedContrastIssue, 'id'>;

const MARKER = '**Total UI Issues Highlighted**';
const UI_HEADER = '| # | Page | Field / UI Component (Location) | Current UI Observation | Expected UI / Copy Specification | Exact UI Change Needed | Severity |';
const CONTRAST_HEADER = '| # | Page | Element / Affected UI Component (Location) | Foreground Color | Background Color | Measured Ratio | WCAG AA Requirement | Pass/Fail Status | Recommended Adjustment & Evidence |';
const separator = (header: string) => header.replace(/[^|]+/g, ' --- ').trim();

const LOCATION = /[([]?\s*location:\s*[[(]?([^)\]]*)[)\]]?\s*[)\]]?/i;
const plain = (text: string) => text.replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
const cellsOf = (line: string) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim());
const cellText = (text: string) => text.replace(/\s*\n\s*/g, ' ').replace(/(?<!\\)\|/g, '\\|').trim() || '-';
const row = (cells: Array<string | number>) => `| ${cells.map(cell => cellText(String(cell))).join(' | ')} |`;

export const isContrastDefectItem = (item: { category?: string; component?: string; detail?: string }): boolean => {
  if (item.category === 'contrast') return true;
  const text = `${item.component || ''} ${item.detail || ''}`.toLowerCase();
  return /contrast|color ratio|fail aa|pass aa/.test(text)
    || /\b\d+(?:\.\d+)?:1\b/.test(text)
    || (/wcag|luminance/.test(text) && /color|ratio|background|foreground/.test(text));
};

/** Text shown on a UI issue's marker. */
export const uiIssueDetail = (issue: Pick<UiRow, 'observation' | 'expected'>) => {
  const expected = plain(issue.expected);
  return plain(issue.observation) + (expected && expected !== '-' ? ` → ${expected}` : '');
};

const isContrastRow = (issue: UiRow) => isContrastDefectItem({ component: plain(issue.component), detail: uiIssueDetail(issue) });

/** A check that fails only the stricter AAA level still passes AA. */
const failsAA = (text: string) => /\bFAIL/i.test(
  text.replace(/\bFAIL\w*\s*[:(-]?\s*(?:WCAG\s*)?AAA\b/gi, '').replace(/\bAAA\s*[:(-]?\s*FAIL\w*/gi, '')
);

const isEmptyFinding = (text: string) => {
  const value = plain(text).toLowerCase();
  return !/[a-z0-9]/.test(value)
    || /^(?:none|n\/a|nil|not applicable)\b/.test(value)
    || /^no (?:[\w,&/-]+ ){0,8}(?:issues?|defects?|errors?|typos?|problems?)\b/.test(value);
};

const locationOf = (text: string) => {
  const numbers = (text.match(LOCATION)?.[1] || '').match(/\d+(?:\.\d+)?/g);
  return numbers && numbers.length >= 2 ? numbers.map(Number) : null;
};
const nameOf = (text: string) => plain(text.replace(LOCATION, ' ').replace(/\[?\s*\b(?:page|screen|frame)\s*#?\d+\s*\]?/gi, ' '))
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const isSameComponent = (first: string, second: string) => {
  const [a, b] = [nameOf(first), nameOf(second)];
  if (a && a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length >= 8 && long.includes(short)) return true;
  const [p, q] = [locationOf(first), locationOf(second)];
  return !!p && !!q && p.length === q.length && p.every((value, index) => Math.abs(value - q[index]) <= 2);
};

/** Pages named by a table cell: "Page 2", "Pages 1-3", "1, 2", "All pages". */
const pagesOf = (text: string, pageCount: number): number[] => {
  if (pageCount === 1) return [1];
  const value = plain(text);
  if (/^\W*(?:all|every|global)\b/i.test(value)) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const list = value.match(/^\W*(?:(?:page|screen|frame|keyframe)s?)?\s*#?\s*(\d+(?:\s*(?:,|&|and|to|-|–)\s*\d+)*)\W*$/i)?.[1];
  const pages = new Set<number>();
  if (list) {
    for (const part of list.split(/,|&|and/i)) {
      const [from, to = from] = (part.match(/\d+/g) || []).map(Number);
      for (let page = from; page <= Math.min(to, pageCount); page++) pages.add(page);
    }
  } else {
    const single = value.match(/\b(?:page|screen|frame|keyframe)\s*#?\s*(\d+)/i)?.[1];
    if (single) pages.add(Number(single));
  }
  return [...pages].filter(page => page >= 1 && page <= pageCount);
};

const PAGE_HEADING = /^(?:#{1,6}\s+[^|\n]{0,30}?|\*\*\W*)\b(?:page|screen|frame|keyframe)\s*#?\s*(\d+)\b/i;
const ISSUE_LABEL = /^(\s*)(?:[-*+•]\s+|#{3,6}\s+)?[*_]*(?:(spelling)\s*(?:and|&)\s*grammar|(layout)\s*(?:and|&)\s*visual)\s+issues\s*[*_]*\s*:?\s*[*_]*\s*(.*)$/i;
const OTHER_LABEL = /^\s*(?:[-*+•]\s+)?[*_]+\s*(?:source|page status|standard requirement status|user action|navigation step|custom instruction|text vs|primary action|touch targets?|actionable developer|color contrast audit|wcag 2)/i;
const isBoundary = (line: string) => /^\s*#{1,6}\s/.test(line) || /^\s*(?:-{3,}|\*{3,})\s*$/.test(line);
const BULLET = /^(\s*)(?:[-*+•]|\d+\.)\s+(.*)$/;

/** Splits a block into findings; deeper bullets and wrapped lines belong to the finding above. */
const findingsOf = (inline: string, lines: string[]) => {
  const findings: string[] = inline.trim() ? [inline.trim()] : [];
  let baseIndent = -1;
  for (const line of lines) {
    if (!line.trim()) continue;
    const bullet = line.match(BULLET);
    if (bullet && baseIndent < 0) baseIndent = bullet[1].length;
    if ((bullet && bullet[1].length <= baseIndent) || findings.length === 0) findings.push((bullet ? bullet[2] : line).trim());
    else findings[findings.length - 1] += ` ${(bullet ? bullet[2] : line).trim()}`;
  }
  return findings.filter(finding => !isEmptyFinding(finding));
};

const findingToRow = (finding: string, page: number): UiRow => {
  const location = finding.match(LOCATION);
  const numbers = locationOf(finding);
  const text = (numbers && location ? finding.replace(location[0], ' ') : finding).replace(/^\[[ x]\]\s*/i, '').trim();
  const labelled = text.match(/^\*\*(.+?)\*\*\s*:?\s*(.*)$/) || text.match(/^([^:]{2,80}):\s+(.+)$/);
  const name = (labelled?.[1] || text.match(/["“]([^"”]+)["”]/)?.[1] || 'UI Component')
    .replace(/\[?\s*\b(?:page|screen)\s*#?\d+\s*\]/gi, ' ').replace(/[[\]]/g, '').replace(/\s+/g, ' ').replace(/[\s:]+$/, '').trim() || 'UI Component';
  return {
    page,
    component: numbers ? `${name} (Location: [${numbers.map(value => `${value}%`).join(', ')}])` : name,
    observation: labelled?.[2]?.trim() || text,
    expected: '-',
    fix: 'Correct as described in the observation',
    severity: 'Medium'
  };
};

const colorsText = (issue: ContrastRow) => [
  issue.foreground !== '-' || issue.background !== '-' ? `${issue.foreground} on ${issue.background}` : '',
  issue.ratio !== '-' ? `ratio ${issue.ratio}` : '',
  issue.requirement !== '-' ? `required ${issue.requirement}` : ''
].filter(Boolean).join(', ');

export const syncUiReportIssues = (report: string, pageCount: number, includeContrast: boolean): string => {
  if (!report.trim() || report.includes(MARKER)) return report;
  const total = Math.max(1, pageCount);
  const output: string[] = [];
  const slots = { ui: -1, contrast: -1 };
  const uiRows: UiRow[] = [];
  const contrastRows: ContrastRow[] = [];
  const findings: UiRow[] = [];
  const pageContrastFindings: ContrastRow[] = [];
  const pageText = new Map<number, string>();
  const unplaced: Array<{ name: string; place: (pages: number[]) => void }> = [];
  // Filled in after every issue is known.
  const pending: Array<{ at: number; render: () => string[] }> = [];
  const later = (render: () => string[]) => { pending.push({ at: output.length, render }); output.push(''); };

  const lines = report.replace(/\r\n/g, '\n').split('\n');
  let page = 0;
  let inRequirements = false;

  const visualOn = (target: number) => numberedUi.filter(issue => issue.page === target);
  const contrastOn = (target: number) => numberedContrast.filter(issue => issue.page === target);
  let numberedUi: SyncedUiIssue[] = [];
  let numberedContrast: SyncedContrastIssue[] = [];

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const heading = line.match(PAGE_HEADING);
    if (/^#{1,2}\s/.test(line) && !heading) {
      page = 0;
      inRequirements = /requirement/i.test(line);
    } else if (heading && !inRequirements) {
      const number = total === 1 ? 1 : Number(heading[1]);
      page = number <= total ? number : 0;
    }
    if (page) pageText.set(page, `${pageText.get(page) || ''} ${line}`);

    // Issue and contrast tables
    if (line.trim().startsWith('|') && /^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/.test(lines[index + 1] || '')) {
      const headers = cellsOf(line).map(cell => plain(cell).toLowerCase());
      const column = (pattern: RegExp) => headers.findIndex(header => pattern.test(header));
      const isContrast = column(/foreground/) >= 0 && column(/ratio/) >= 0 && column(/status|pass.?fail|result/) >= 0;
      const isIssues = !isContrast && !inRequirements && column(/component|field|element/) >= 0
        && column(/observation|issue|defect|current/) >= 0 && column(/severity|change|fix/) >= 0;
      if (isContrast || isIssues) {
        const kind = isContrast ? 'contrast' : 'ui';
        if (slots[kind] < 0) { slots[kind] = output.length; output.push(''); }
        const pageColumn = headers.findIndex(header => /^(?:page|screen|frame)/.test(header));
        const sectionPage = page;
        const addRows = <T extends { page: number }>(target: T[], value: T, name: string, pageCell: string) => {
          const place = (pages: number[]) => pages.forEach(target_ => target.push({ ...value, page: target_ }));
          const named = pagesOf(pageCell, total);
          const inName = named.length ? named : pagesOf(name, total);
          if (inName.length) place(inName);
          else if (sectionPage) place([sectionPage]);
          else unplaced.push({ name, place });
        };
        for (index += 2; index < lines.length && lines[index].trim().startsWith('|'); index++) {
          const cells = cellsOf(lines[index]);
          const cell = (position: number) => (position >= 0 && cells[position]) || '-';
          const pageCell = pageColumn >= 0 ? cell(pageColumn) : '';
          if (isContrast) {
            const element = cell(column(/element|component|affected|area|ui item/));
            if (isEmptyFinding(element)) continue;
            addRows(contrastRows, {
              page: 0, element, foreground: cell(column(/foreground/)), background: cell(column(/background/)), ratio: cell(column(/ratio/)),
              requirement: cell(column(/requirement|standard|threshold/)), status: cell(column(/status|pass.?fail|result/)),
              recommendation: cell(column(/recommend|adjust|evidence|fix/))
            }, element, pageCell);
          } else {
            const component = cell(headers.findIndex((header, position) => position !== pageColumn && /component|field|element/.test(header)));
            const observation = cell(headers.findIndex((header, position) => position !== pageColumn && /observation|issue|defect|current/.test(header)));
            if (isEmptyFinding(observation) || isEmptyFinding(component)) continue;
            addRows(uiRows, {
              page: 0, component, observation, expected: cell(column(/expected|specification/)), fix: cell(column(/change|fix|resolution/)), severity: cell(column(/severity/))
            }, component, pageCell);
          }
        }
        index--;
        continue;
      }
    }

    // Spelling and layout findings inside a page section
    const label = page && line.match(ISSUE_LABEL);
    if (label) {
      const block: string[] = [];
      while (index + 1 < lines.length && !isBoundary(lines[index + 1]) && !ISSUE_LABEL.test(lines[index + 1])
        && !OTHER_LABEL.test(lines[index + 1]) && !PAGE_HEADING.test(lines[index + 1])) block.push(lines[++index]);
      pageText.set(page, `${pageText.get(page)} ${block.join(' ')}`);
      findings.push(...findingsOf(label[4], block).map(finding => findingToRow(finding, page)));
      const current = page;
      // Both lists become one, at the place of the first label.
      if (!pending.some(item => (item as any).page === current)) {
        later(() => {
          const issues = visualOn(current);
          return [`- **UI Issues Highlighted on this Page**: ${issues.length}`,
            ...issues.map(issue => `  - **#${issue.id} ${plain(issue.component)}**: ${issue.observation}`), ''];
        });
        (pending[pending.length - 1] as any).page = current;
      }
      continue;
    }

    // Contrast findings inside a page section
    if (page && !heading && /^\s*(?:#{3,6}\s|\*\*)/.test(line) && /contrast/i.test(line)) {
      const block: string[] = [];
      while (index + 1 < lines.length && !isBoundary(lines[index + 1]) && !PAGE_HEADING.test(lines[index + 1])
        && !/^\s*\*\*.*checklist/i.test(lines[index + 1])) block.push(lines[++index]);
      if (!includeContrast) continue;
      const current = page;
      output.push(line);
      for (const finding of findingsOf('', block)) {
        if (/touch target|focus/i.test(finding.slice(0, 60))) { output.push(`- ${finding}`); continue; }
        if (!failsAA(finding) || /\b(?:no|0|zero)\b[^.]{0,40}\bfail/i.test(finding)) continue;
        const item = findingToRow(finding, current);
        pageContrastFindings.push({
          page: current, element: item.component, foreground: '-', background: '-', ratio: finding.match(/\d+(?:\.\d+)?:1\b/)?.[0] || '-',
          requirement: '-', status: '**FAIL**', recommendation: item.observation
        });
      }
      later(() => {
        const issues = contrastOn(current);
        return [`- **Contrast Issues Highlighted on this Page**: ${issues.length}`,
          ...issues.map(issue => `  - **#${issue.id} ${plain(issue.element)}**: ${colorsText(issue) || issue.recommendation}`), ''];
      });
      continue;
    }

    // Lines whose totals must follow the final list
    const bullet = line.match(/^\s*[-*+]\s+\*\*\s*([^*]+?)\s*:?\s*\*\*/)?.[1].toLowerCase() || '';
    if (page && bullet.startsWith('page status')) {
      const current = page;
      later(() => {
        const count = visualOn(current).length + contrastOn(current).length;
        return [count > 0 && /passed|no visual/i.test(line) ? '- **Page Status**: MINOR ISSUES' : line];
      });
      continue;
    }
    if (/^total (?:ui |visual |contrast |color contrast )?(?:issues|defects)\b/.test(bullet)) continue;
    if (!page && includeContrast && /^(?:overall contrast status|total elements evaluated|passing elements count|failing elements count|affected ui elements|pass\/fail breakdown)/.test(bullet)) {
      while (/^(?:affected|pass\/fail)/.test(bullet) && index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) index++;
      later(() => {
        const failing = numberedContrast.length;
        const all = failing + passing.length;
        if (bullet.startsWith('overall')) return [`- **Overall Contrast Status**: ${failing ? 'FAIL (WCAG 2.1 AA Violations Detected)' : 'PASS (WCAG 2.1 AA)'}`];
        if (bullet.startsWith('total')) return [`- **Total Elements Evaluated**: ${all}`];
        if (bullet.startsWith('passing')) return [`- **Passing Elements Count**: ${passing.length} / ${all}`];
        if (bullet.startsWith('failing')) return [`- **Failing Elements Count**: ${failing} / ${all}`];
        if (bullet.startsWith('affected')) return [`- **Affected UI Elements**: ${numberedContrast.map(issue => plain(issue.element.replace(LOCATION, ' '))).join('; ') || 'None'}`];
        return [`- **Pass/Fail Breakdown**: ${passing.length} passing, ${failing} failing`];
      });
      continue;
    }
    output.push(line);
  }

  // A row without a page goes to the page whose section mentions it, otherwise to page 1.
  for (const { name, place } of unplaced) {
    const key = nameOf(name);
    const match = [...pageText].find(([, text]) => key && nameOf(text).includes(key));
    place([match?.[0] || 1]);
  }

  const passing = contrastRows.filter(item => !failsAA(item.status));
  const failing = contrastRows.filter(item => failsAA(item.status));
  const seen = new Set<string>();
  const issues = uiRows.filter(item => {
    const key = `${item.page}|${nameOf(item.component)}|${locationOf(item.component) || ''}|${plain(item.observation).toLowerCase()}`;
    return !seen.has(key) && !!seen.add(key);
  });
  // Each table row accounts for one page finding; other findings are added.
  const used = new Set<UiRow>();
  for (const finding of findings) {
    const match = issues.find(item => !used.has(item) && item.page === finding.page && isSameComponent(item.component, finding.component));
    if (match) used.add(match);
    else { issues.push(finding); used.add(finding); }
  }
  if (includeContrast) {
    for (const item of issues.filter(isContrastRow)) {
      if (failing.some(check => check.page === item.page && isSameComponent(check.element, item.component))) continue;
      failing.push({
        page: item.page, element: item.component, foreground: '-', background: '-',
        ratio: plain(item.observation).match(/\d+(?:\.\d+)?:1\b/)?.[0] || '-', requirement: '-', status: '**FAIL**',
        recommendation: `${item.observation}. ${item.fix}`
      });
    }
    const covered = new Set(failing.map(item => item.page));
    failing.push(...pageContrastFindings.filter(item => !covered.has(item.page)));
  }

  const number = <T extends { page: number }>(items: T[]): Array<T & { id: number }> => {
    const next = new Map<number, number>();
    return [...items].sort((a, b) => a.page - b.page).map(item => {
      next.set(item.page, (next.get(item.page) || 0) + 1);
      return { ...item, id: next.get(item.page)! };
    });
  };
  numberedUi = number(issues.filter(item => !isContrastRow(item)));
  numberedContrast = includeContrast ? number(failing) : [];

  const uiTable = [UI_HEADER, separator(UI_HEADER), ...(numberedUi.length
    ? numberedUi.map(item => row([`#${item.id}`, `Page ${item.page}`, item.component, item.observation, item.expected, item.fix, item.severity]))
    : [row(['-', '-', 'None', 'No UI issues detected', '-', '-', '-'])])];
  const contrastLine = (id: string, item: ContrastRow) => row([id, `Page ${item.page}`, item.element, item.foreground, item.background, item.ratio, item.requirement, item.status, item.recommendation]);
  const contrastTable = [CONTRAST_HEADER, separator(CONTRAST_HEADER),
    ...numberedContrast.map(item => contrastLine(`#${item.id}`, item)), ...passing.map(item => contrastLine('-', item))];

  const replacements = new Map<number, string[]>(pending.map(item => [item.at, item.render()]));
  if (slots.ui >= 0) replacements.set(slots.ui, uiTable);
  if (slots.contrast >= 0) replacements.set(slots.contrast, includeContrast ? contrastTable : []);

  const summary = [`- ${MARKER}: ${numberedUi.length}`];
  if (includeContrast) summary.push(`- **Total Contrast Issues Highlighted**: ${numberedContrast.length}`);
  if (total > 1) {
    for (let current = 1; current <= total; current++) {
      summary.push(`  - Page ${current}: ${visualOn(current).length} UI issue(s)${includeContrast ? `, ${contrastOn(current).length} contrast issue(s)` : ''}`);
    }
  }
  const result = output.flatMap((line, index) => replacements.get(index) || [line]);
  const anchor = result.findIndex(line => /total pages \/ screens analyzed/i.test(line));
  if (anchor >= 0) result.splice(anchor + 1, 0, ...summary);
  else {
    const title = result.findIndex(line => /^#\s/.test(line));
    result.splice(title + 1, 0, '', ...summary, '');
  }
  if (slots.ui < 0) result.push('', '## 🎯 DETECTED UI ISSUES', '', ...uiTable);
  if (includeContrast && slots.contrast < 0) result.push('', '## 🎨 COLOR CONTRAST FINDINGS', '', ...contrastTable);
  return result.join('\n').trim();
};

/** Returns null for reports created before issue lists were synced. */
export const readSyncedUiIssues = (report: string): { visual: SyncedUiIssue[]; contrast: SyncedContrastIssue[] } | null => {
  if (!report?.includes(MARKER)) return null;
  const lines = report.split('\n');
  if (!lines.includes(UI_HEADER)) return null;
  const read = (header: string) => {
    const start = lines.indexOf(header);
    const rows: string[][] = [];
    for (let index = start + 2; start >= 0 && lines[index]?.startsWith('|'); index++) {
      const cells = cellsOf(lines[index]).map(cell => cell.replace(/\\\|/g, '|'));
      if (/^#\d+$/.test(cells[0])) rows.push(cells);
    }
    return rows.map(cells => ({ id: Number(cells[0].slice(1)), page: Number(cells[1].replace(/\D/g, '')), cells: cells.slice(2) }));
  };
  return {
    visual: read(UI_HEADER).map(({ id, page, cells: [component, observation, expected, fix, severity] }) =>
      ({ id, page, component, observation, expected, fix, severity })),
    contrast: read(CONTRAST_HEADER).map(({ id, page, cells: [element, foreground, background, ratio, requirement, status, recommendation] }) =>
      ({ id, page, element, foreground, background, ratio, requirement, status, recommendation }))
  };
};
