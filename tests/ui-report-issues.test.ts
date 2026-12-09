import test from 'node:test';
import assert from 'node:assert/strict';
import { isContrastDefectItem, readSyncedUiIssues, syncUiReportIssues, uiIssueDetail } from '../utils/uiReportIssues';

const report = `# 🧪 Comprehensive Application UI Analysis Report

## 1. NORMAL UI TESTING REPORT — OVERALL VALIDATION SUMMARY
- **Overall UI Quality Score**: 71%
- **Total Pages / Screens Analyzed**: 2
- **Total Issues**: 9

## 🎨 2. WCAG 2.1 COLOR CONTRAST REPORT & AUDIT
- **Overall Contrast Status**: FAIL
- **Total Elements Evaluated**: 12
- **Passing Elements Count**: 7 / 12
- **Failing Elements Count**: 5 / 12

| Page # | Element / Affected UI Component | Foreground Color | Background Color | Measured Ratio | WCAG AA Requirement | Pass/Fail Status | Recommended Adjustment & Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Page 1 | Title | #111 | #FFF | 12:1 | 4.5:1 | **PASS** | Compliant |
| Page 1 | Subtitle (Location: [10%, 20%, 30%, 5%]) | #999 | #FFF | 2.8:1 | 4.5:1 | **FAIL** | Darken |
| All pages | Footer link | #AAA | #FFF | 2.3:1 | 4.5:1 | **FAIL** | Darken |
| Page 2 | Menu | #666 | #FFF | 5.7:1 | 4.5:1 | PASS AA / FAIL AAA | Fine |

### 🔍 Contrast Findings & Evidence Breakdown
- **Affected UI Elements**: five elements
  - Something
- **Pass/Fail Breakdown**: 7 passing, 5 failing

## 📋 3. STANDARD REQUIREMENT VALIDATION
#### [SCREEN 1: Login] — MISMATCHED
- **Actual UI Finding**: Logo differs

## 🎯 4. FIELD-BY-FIELD ACTIONABLE UI CHANGES & DETECTED ISSUES
| Page # / Screen | Field / UI Component (Location: [X%, Y%, Width%, Height%]) | Current UI Observation | Expected UI / Copy Specification | Exact UI Change Needed | Severity |
| --- | --- | --- | --- | --- | --- |
| Page 1 | Login Button (Location: [40%, 60%, 20%, 6%]) | Label reads "Lgin" | Login | Fix text | High |
| Page 2 | Orders Table (Location: [5%, 30%, 90%, 50%]) | Columns are misaligned | Aligned | Align | Medium |
| Page 2 | Export Button | Low contrast label | 4.5:1 contrast | Darken | High |

## 5. PAGE-BY-PAGE / WALKTHROUGH SCREEN ANALYSIS

### PAGE 1: Login
- **Page Status**: MATCHED - PASSED
- **Spelling and Grammar Issues**:
  - **[Login Button (Location: [40%, 60%, 20%, 6%])]**: ~~Lgin~~ should be **Login**
- **Layout & Visual Issues**:
- **[Login Button (Location: [40%, 60%, 20%, 6%])]**: Button sits 6px too low
  - Move it up

#### 🎨 WCAG 2.1 Color Contrast & Accessibility Status
- **Text vs Background Contrast Ratio**: 2.8:1 FAIL
- **Touch Targets & Focus Indicators**: 44px ok

#### 📋 Actionable Developer Checklist
- [ ] Fix the label

---

### PAGE 2: Orders
- **Page Status**: MAJOR ISSUES
- **Spelling and Grammar Issues**: No spelling or grammar issues detected.
- **Layout & Visual Issues**: No layout issues detected.
`;

test('report totals, tables and page sections use the list that is drawn on the screenshots', () => {
  const synced = syncUiReportIssues(report, 2, true);
  const issues = readSyncedUiIssues(synced)!;
  assert.deepEqual(issues.visual.map(i => [i.page, i.id, i.component.split(' (')[0]]), [[1, 1, 'Login Button'], [1, 2, 'Login Button'], [2, 1, 'Orders Table']]);
  assert.deepEqual(issues.contrast.map(i => [i.page, i.id, i.element.split(' (')[0]]), [[1, 1, 'Subtitle'], [1, 2, 'Footer link'], [2, 1, 'Footer link'], [2, 2, 'Export Button']]);
  assert.match(issues.visual[1].observation, /6px too low Move it up/);
  assert.match(synced, /Total UI Issues Highlighted\*\*: 3\n- \*\*Total Contrast Issues Highlighted\*\*: 4\n {2}- Page 1: 2 UI issue\(s\), 2 contrast issue\(s\)/);
  assert.match(synced, /Failing Elements Count\*\*: 4 \/ 6/);
  assert.match(synced, /Pass\/Fail Breakdown\*\*: 2 passing, 4 failing/);
  assert.equal(synced.match(/UI Issues Highlighted on this Page\*\*: 2/g)?.length, 1);
  assert.match(synced, /Contrast Issues Highlighted on this Page\*\*: 2/);
  assert.doesNotMatch(synced, /MATCHED - PASSED|Total Issues\*\*: 9|five elements/);
  assert.match(synced, /Touch Targets/);
  assert.match(synced, /Logo differs/);
  assert.match(synced, /- \[ \] Fix the label/);
  // The drawing code filters contrast items out of the UI screenshot.
  assert.ok(issues.visual.every(i => !isContrastDefectItem({ component: i.component, detail: uiIssueDetail(i) })));
  assert.equal(syncUiReportIssues(synced, 2, true), synced);
});

test('with contrast off, contrast items are in neither the report list nor the screenshots', () => {
  const synced = syncUiReportIssues(report, 2, false);
  const issues = readSyncedUiIssues(synced)!;
  assert.equal(issues.visual.length, 3);
  assert.equal(issues.contrast.length, 0);
  assert.doesNotMatch(synced, /Total Contrast Issues|Export Button/);
});

test('one screenshot receives every issue, and a page column is not required', () => {
  const single = report.replace(/\| Page # \| Element/, '| Element').replace(/^(\| (?:Page \d|All pages)) (\| (?:Title|Subtitle|Footer|Menu))/gm, '$2');
  const issues = readSyncedUiIssues(syncUiReportIssues(single, 1, true))!;
  assert.ok([...issues.visual, ...issues.contrast].every(i => i.page === 1));
  assert.equal(issues.contrast.length, 3);
});

test('clean and unstructured reports stay consistent', () => {
  const clean = syncUiReportIssues('# Report\n\n### PAGE 1: Home\n- **Page Status**: MATCHED - PASSED\n- **Layout & Visual Issues**: No layout issues detected.', 1, true);
  assert.match(clean, /Total UI Issues Highlighted\*\*: 0/);
  assert.match(clean, /MATCHED - PASSED/);
  assert.deepEqual(readSyncedUiIssues(clean), { visual: [], contrast: [] });
  const bulletsOnly = syncUiReportIssues('# Report\n### PAGE 1: Home\n- **Layout & Visual Issues**:\n  - **Logo**: cut off | cropped', 1, false);
  assert.equal(readSyncedUiIssues(bulletsOnly)!.visual[0].observation, 'cut off | cropped');
  assert.equal(readSyncedUiIssues(report), null);
});
