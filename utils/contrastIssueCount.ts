// The UI Testing "Check Color Contrast in UI" image draws the contrast issues
// and, when issueIncludesUi is set, the UI design issues of the Defects image
// too. Its stored count is the total; these labels split it again so the tab
// and badge match the report's "Total Contrast Issues" and "Total UI Issues".

export const contrastIssueCountLabel = (
  totalOnContrastImage: number,
  uiIssueCount: number,
  includesUi: boolean
): { short: string; badge: string } => {
  const total = Math.max(0, totalOnContrastImage || 0);
  if (!includesUi) return { short: `${total}`, badge: `${total} CONTRAST ISSUES` };
  const ui = Math.max(0, Math.min(total, uiIssueCount || 0));
  const contrast = total - ui;
  return ui > 0
    ? { short: `${contrast} + ${ui} UI`, badge: `${contrast} CONTRAST + ${ui} UI ISSUES` }
    : { short: `${contrast}`, badge: `${contrast} CONTRAST ISSUES` };
};
