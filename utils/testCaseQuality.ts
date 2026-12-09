/**
 * Quality check for generated test cases: flags cases whose steps or expected
 * result are too thin for someone to execute (e.g. a single "Click username
 * field" step, or "Should work"). Flagged cases are sent back to the AI for a
 * targeted rewrite. The rules are structural (counts and lengths), not
 * keyword lists, so they apply to any domain or wording.
 */

const words = (text: unknown): number => String(text ?? '').trim().split(/\s+/).filter(Boolean).length;

export const TEST_CASE_QUALITY_RULES = `TEST STEP & EXPECTED RESULT QUALITY (MANDATORY FOR EVERY TEST CASE)
- Steps are a complete, ordered procedure someone new to the product can follow: start from where the user begins (open the page/URL or screen, sign in when the requirement needs it), then perform the action under test, then the check.
- Each step is one concrete user action that names the exact UI element (its visible label, button text, field name or menu item) and the exact input value when data is entered, e.g. Enter 'standard_user' in the Username field.
- Usually 3 or more steps; never a single vague step such as "Click username field" or "Load page".
- The expected result states the specific, observable outcome: which message, page, value, state or element appears or changes, with exact text or values where the requirement gives them. Never "should work", "is successful" or a restated title.
- Use only behaviour supported by the provided requirements and inputs; do not invent features.`;

export interface WeakCaseCheckOptions {
  /** Minimum number of steps (default 2). */
  minSteps?: number;
  /** Minimum words per step (default 3). */
  minStepWords?: number;
  /** Minimum words in the expected result (default 5). */
  minExpectedWords?: number;
  /** Only check these parts when present in the requested layout. */
  checkSteps?: boolean;
  checkExpected?: boolean;
}

/** Returns the reasons a case is too thin to execute (empty when it is fine). */
export const weakCaseReasons = (testCase: Record<string, any>, options: WeakCaseCheckOptions = {}): string[] => {
  const { minSteps = 2, minStepWords = 3, minExpectedWords = 5, checkSteps = true, checkExpected = true } = options;
  const reasons: string[] = [];
  if (checkSteps) {
    const steps = (Array.isArray(testCase?.steps) ? testCase.steps : []).map((step: unknown) => String(step ?? '').trim()).filter(Boolean);
    if (steps.length < minSteps) reasons.push(`only ${steps.length} step(s)`);
    const vague = steps.filter((step: string) => words(step.replace(/^\s*\d+[.)]\s*/, '')) < minStepWords);
    if (vague.length) reasons.push(`vague step(s): ${vague.slice(0, 3).map((step: string) => `"${step}"`).join(', ')}`);
  }
  if (checkExpected && words(testCase?.expectedResult) < minExpectedWords) {
    reasons.push(`expected result too vague ("${String(testCase?.expectedResult ?? '').trim()}")`);
  }
  return reasons;
};

/** Indexes of weak cases with their reasons. */
export const findWeakCases = (cases: Array<Record<string, any>>, options: WeakCaseCheckOptions = {}): Array<{ index: number; reasons: string[] }> =>
  (cases || []).map((testCase, index) => ({ index, reasons: weakCaseReasons(testCase, options) }))
    .filter(item => item.reasons.length > 0);

/** A rewrite is accepted only when it is no weaker than the original. */
export const isImprovement = (original: Record<string, any>, rewritten: Record<string, any>, options: WeakCaseCheckOptions = {}): boolean =>
  Boolean(rewritten) && weakCaseReasons(rewritten, options).length < weakCaseReasons(original, options).length;
