/**
 * AI Test Cases from screenshots: keep the order in which the screenshots were
 * uploaded. Each generated case carries "sourceScreenshot" (1 = first upload);
 * cases are grouped by it, keeping the AI's order inside each screenshot.
 */

/** 1-based screenshot number of a case, or null when the AI did not say. */
export const screenshotNumberOf = (testCase: any, screenshotCount: number): number | null => {
  const raw = testCase?.sourceScreenshot ?? testCase?.screenshotNumber;
  let value = typeof raw === 'number' ? raw : parseInt(String(raw ?? '').replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(value) || value < 1) {
    // Fall back to a "[Screenshot 2]" / "Screenshot 2:" reference in the title or steps.
    const text = `${testCase?.title || ''} ${Array.isArray(testCase?.steps) ? testCase.steps.join(' ') : ''}`;
    const match = text.match(/screenshot\s*#?\s*(\d{1,2})\b/i);
    value = match ? parseInt(match[1], 10) : NaN;
  }
  if (!Number.isFinite(value) || value < 1) return null;
  return screenshotCount > 0 ? Math.min(value, screenshotCount) : value;
};

/**
 * Stable sort by screenshot number. A case without a number stays with the
 * case before it (it usually continues the same screen).
 */
export const orderCasesByScreenshot = <T>(cases: T[], screenshotCount: number): T[] => {
  if (!Array.isArray(cases) || cases.length < 2 || screenshotCount < 2) return cases;
  let previous = 1;
  const keyed = cases.map((testCase, index) => {
    const number = screenshotNumberOf(testCase, screenshotCount);
    if (number !== null) previous = number;
    return { testCase, index, number: number ?? previous };
  });
  if (!keyed.some(item => item.number !== keyed[0].number)) return cases;
  return keyed
    .sort((a, b) => a.number - b.number || a.index - b.index)
    .map(item => item.testCase);
};

/** Prompt rules that make the AI follow the upload order. */
export const buildScreenshotOrderRules = (screenshotNames: string[]): string => {
  if (screenshotNames.length === 0) return '';
  const list = screenshotNames.map((name, index) => `  Screenshot ${index + 1}${name ? ` = "${name}"` : ''}`).join('\n');
  return `========================================
SCREENSHOT ORDER (MANDATORY):
========================================
The screenshots are numbered in the order the user uploaded them:
${list}
- Work through the screenshots strictly in this order: first all test cases for Screenshot 1, then Screenshot 2, and so on. Never mix the order.
- Set "sourceScreenshot" on every test case to the number of the screenshot it tests (1 for the first uploaded screenshot). A case covering a flow across screens uses the screenshot where the flow starts.`;
};
