/**
 * How many test scenarios to ask the AI for, and how many to keep.
 *
 * Earlier the prompt asked for "typically 2 to 5" scenarios (or "1 to 2" when
 * a single user story was detected) and the result was cut to 5 / 2, so a
 * login page or a detailed feature description lost most of its positive,
 * negative and edge scenarios.
 */

/** Most scenarios kept for one URL, description or single user story. */
export const MAX_GENERAL_SCENARIOS = 25;
/** Most scenarios kept per story when many user stories are generated one by one. */
export const MAX_SCENARIOS_PER_STORY_ITEM = 10;

const COMPREHENSIVE_REQUEST = /\b(comprehensive|exhaustive|thorough|complete coverage|full coverage|all (?:the )?(?:possible |required |relevant )?(?:positive|negative|edge|scenarios|test scenarios|cases)|every (?:possible )?scenario|positive\s*(?:,|and|&|\/)\s*negative|negative\s*(?:,|and|&|\/)\s*positive|all (?:possible )?combinations)\b/i;

/** True when the instructions or description ask for wide positive/negative coverage. */
export const wantsComprehensiveScenarios = (...texts: Array<string | undefined | null>): boolean =>
  texts.some(text => COMPREHENSIVE_REQUEST.test(String(text || '')));

export interface ScenarioCountPlan {
  /** Prompt text that tells the AI how many scenarios to write. */
  directive: string;
  /** Most scenarios kept after de-duplication. */
  cap: number;
}

export const planScenarioCount = (input: {
  requestedCount?: number | null;
  coversScreenshots?: boolean;
  screenshotCount?: number;
  maxScreenshotScenarios?: number;
  /** One story out of a multi-story document, generated on its own. */
  isMultiStoryItem?: boolean;
  storyLabel?: string;
  comprehensive?: boolean;
}): ScenarioCountPlan => {
  const maxScreens = input.maxScreenshotScenarios || 50;
  if (input.requestedCount) {
    return {
      directive: `CRITICAL SCENARIO COUNT DIRECTIVE: The user explicitly requested EXACTLY ${input.requestedCount} scenario(s). You MUST generate EXACTLY ${input.requestedCount} distinct scenario(s) (no more, no less).${input.coversScreenshots ? ' Spread them across all attached screenshots.' : ''}`,
      cap: Math.max(input.requestedCount, 1)
    };
  }

  if (input.coversScreenshots) {
    return {
      directive: `CRITICAL SCENARIO COUNT DIRECTIVE: There is no fixed scenario count. Go through the ${input.screenshotCount || 0} attached screenshot(s) one by one. For EACH screenshot, list every page, form, and function it shows, then generate a separate scenario for each distinct function (for example search, filter, add, edit, delete, navigation, form submission), plus negative or edge scenarios for visible inputs and validations. Every screenshot MUST be covered, and no visible function may be skipped. Return at most ${maxScreens} scenarios in total.`,
      cap: maxScreens
    };
  }

  const coverageRules = [
    'one Positive scenario for each distinct function or successful workflow',
    'a separate Negative scenario for EACH validation rule, required field, invalid format, wrong value, unauthorized action and error message (e.g. for a login page: wrong password, unregistered user, blank username, blank password, both blank, invalid email format, locked account)',
    'Edge scenarios for boundaries and unusual-but-valid input (minimum/maximum length, special characters, leading/trailing spaces, case sensitivity, repeated submission)',
    'scenarios for every visible related control or flow (e.g. forgot password, remember me, show/hide password, links, logout, session behaviour)'
  ];

  if (input.isMultiStoryItem) {
    return {
      directive: `CRITICAL SCENARIO COUNT DIRECTIVE: You are generating test scenarios for ONE specific User Story (${input.storyLabel || 'Story'}). Cover EVERY acceptance criterion of this story: ${coverageRules.slice(0, 3).join('; ')}. Do not add scenarios unrelated to this story. Usually 3 to ${MAX_SCENARIOS_PER_STORY_ITEM} scenarios; return at most ${MAX_SCENARIOS_PER_STORY_ITEM}.`,
      cap: MAX_SCENARIOS_PER_STORY_ITEM
    };
  }

  const minimum = input.comprehensive ? 12 : 6;
  return {
    directive: `CRITICAL SCENARIO COUNT DIRECTIVE: There is no fixed small count. Cover the input completely: ${coverageRules.join('; ')}. Each scenario must test one distinct behaviour, so do not pad with reworded duplicates, but never merge different validations into one scenario.${input.comprehensive ? ' The user asked for comprehensive positive AND negative coverage, so every applicable category must be present.' : ''} For a page, form or feature this is usually ${minimum} to 20 scenarios; return at most ${MAX_GENERAL_SCENARIOS}.`,
    cap: MAX_GENERAL_SCENARIOS
  };
};
