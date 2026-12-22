/**
 * Project features that a Super Admin can switch on or off for one project.
 * The one list used by the browser (menu, pages, Edit Project) and the server
 * (blocking API calls). Core areas (login, dashboard, projects, AI user stories,
 * scenarios, test cases, functional test cases, access control, payments,
 * credits) are not listed here, so they can never be switched off.
 *
 * A project with no saved choices uses each feature's default: everything on,
 * so existing projects keep working exactly as before.
 */

export type ProjectFeatureKey =
  | 'scriptGenerator'
  | 'webRecordPlay'
  | 'mobileRecordPlay'
  | 'apiTesting'
  | 'performanceApi'
  | 'webPerformance'
  | 'uiTesting'
  | 'scriptExecution'
  | 'apiExecution'
  | 'performanceExecution'
  | 'reports'
  | 'jiraIntegration'
  | 'githubIntegration'
  | 'slackIntegration';

export type ProjectFeatureGroup = 'Automation' | 'Testing tools' | 'Execution Hub' | 'Reports' | 'Integrations';

export interface ProjectFeatureDefinition {
  key: ProjectFeatureKey;
  label: string;
  description: string;
  group: ProjectFeatureGroup;
  default: boolean;
  /** Every one of these must be on. */
  requires?: ProjectFeatureKey[];
  /** At least one of these must be on. */
  requiresAny?: ProjectFeatureKey[];
}

export type ProjectFeatureMap = Partial<Record<ProjectFeatureKey, boolean>>;
export type ResolvedProjectFeatures = Record<ProjectFeatureKey, boolean>;

export const PROJECT_FEATURE_GROUPS: ProjectFeatureGroup[] = ['Automation', 'Testing tools', 'Execution Hub', 'Reports', 'Integrations'];

export const PROJECT_FEATURES: ProjectFeatureDefinition[] = [
  { key: 'scriptGenerator', label: 'Script Generator', description: 'Generate, refine and migrate automation scripts with AI.', group: 'Automation', default: true },
  { key: 'webRecordPlay', label: 'Web Record & Play', description: 'Record web flows in the browser and play them back.', group: 'Automation', default: true },
  { key: 'mobileRecordPlay', label: 'Mobile Record & Play', description: 'Record and play back flows on mobile apps and devices.', group: 'Automation', default: true },
  { key: 'apiTesting', label: 'API Testing', description: 'Send API requests and build API test suites.', group: 'Testing tools', default: true },
  { key: 'performanceApi', label: 'Performance API Testing', description: 'Load-test APIs with JMeter scenarios.', group: 'Testing tools', default: true },
  { key: 'webPerformance', label: 'Web Performance Testing', description: 'Measure web page speed (Super Admin only, as today).', group: 'Testing tools', default: true },
  { key: 'uiTesting', label: 'UI Testing', description: 'Check screens against Figma designs and UI rules.', group: 'Testing tools', default: true },
  { key: 'scriptExecution', label: 'Script Execution', description: 'Run automation scripts and recorded flows from the Execution Hub.', group: 'Execution Hub', default: true, requiresAny: ['scriptGenerator', 'webRecordPlay', 'mobileRecordPlay'] },
  { key: 'apiExecution', label: 'API Execution', description: 'Run API test suites from the Execution Hub.', group: 'Execution Hub', default: true, requires: ['apiTesting'] },
  { key: 'performanceExecution', label: 'Performance API Testing Execution', description: 'Run performance tests from the Execution Hub.', group: 'Execution Hub', default: true, requires: ['performanceApi'] },
  { key: 'reports', label: 'Reports', description: 'Project reports and execution summaries.', group: 'Reports', default: true },
  { key: 'jiraIntegration', label: 'Jira Integration', description: 'Connect to Jira and create issues.', group: 'Integrations', default: true },
  { key: 'githubIntegration', label: 'GitHub Integration', description: 'Push scripts to GitHub repositories.', group: 'Integrations', default: true },
  { key: 'slackIntegration', label: 'Slack Integration', description: 'Send run results to Slack.', group: 'Integrations', default: true }
];

const FEATURE_BY_KEY = new Map(PROJECT_FEATURES.map(feature => [feature.key, feature]));

export const isProjectFeatureKey = (value: unknown): value is ProjectFeatureKey =>
  typeof value === 'string' && FEATURE_BY_KEY.has(value as ProjectFeatureKey);

export const getProjectFeature = (key: ProjectFeatureKey): ProjectFeatureDefinition => FEATURE_BY_KEY.get(key)!;

/** The saved choice, or the default when nothing was saved. Ignores dependencies. */
export const storedFeatureValue = (features: ProjectFeatureMap | null | undefined, key: ProjectFeatureKey): boolean => {
  const saved = features?.[key];
  return typeof saved === 'boolean' ? saved : getProjectFeature(key).default;
};

/** The features this one needs that are switched off in `features`. */
export const missingDependencies = (features: ProjectFeatureMap | null | undefined, key: ProjectFeatureKey): ProjectFeatureKey[] => {
  const feature = getProjectFeature(key);
  const missing = (feature.requires || []).filter(required => !storedFeatureValue(features, required));
  if (feature.requiresAny?.length && !feature.requiresAny.some(option => storedFeatureValue(features, option))) {
    missing.push(...feature.requiresAny);
  }
  return missing;
};

/** On only when switched on and everything it needs is on. */
export const isProjectFeatureEnabled = (features: ProjectFeatureMap | null | undefined, key: ProjectFeatureKey): boolean =>
  storedFeatureValue(features, key) && missingDependencies(features, key).length === 0;

export const resolveProjectFeatures = (features: ProjectFeatureMap | null | undefined): ResolvedProjectFeatures =>
  Object.fromEntries(PROJECT_FEATURES.map(feature => [feature.key, isProjectFeatureEnabled(features, feature.key)])) as ResolvedProjectFeatures;

export const describeDependency = (key: ProjectFeatureKey): string => {
  const feature = getProjectFeature(key);
  if (feature.requires?.length) return `Needs ${feature.requires.map(required => getProjectFeature(required).label).join(' and ')}.`;
  if (feature.requiresAny?.length) return `Needs ${feature.requiresAny.map(option => getProjectFeature(option).label).join(' or ')}.`;
  return '';
};

/** Features that would lose a dependency if `key` were switched off. */
export const dependentFeatures = (features: ProjectFeatureMap | null | undefined, key: ProjectFeatureKey): ProjectFeatureKey[] => {
  const after: ProjectFeatureMap = { ...features, [key]: false };
  return PROJECT_FEATURES
    .filter(feature => feature.key !== key && storedFeatureValue(features, feature.key))
    .filter(feature => missingDependencies(features, feature.key).length === 0 && missingDependencies(after, feature.key).length > 0)
    .map(feature => feature.key);
};

export interface FeatureUpdateResult {
  ok: boolean;
  /** The complete map to save: every key, as a boolean. */
  features?: Record<ProjectFeatureKey, boolean>;
  error?: string;
}

/**
 * Checks a requested update against the current choices. Refuses unknown keys,
 * values that are not true/false, and any switched-on feature whose
 * dependencies would be off.
 */
export const validateProjectFeatureUpdate = (current: ProjectFeatureMap | null | undefined, update: unknown): FeatureUpdateResult => {
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    return { ok: false, error: 'Send the features as an object of true/false values.' };
  }
  const entries = Object.entries(update as Record<string, unknown>);
  if (entries.length === 0) return { ok: false, error: 'No feature changes were sent.' };
  for (const [key, value] of entries) {
    if (!isProjectFeatureKey(key)) return { ok: false, error: `Unknown feature: ${key}.` };
    if (typeof value !== 'boolean') return { ok: false, error: `The value for ${key} must be true or false.` };
  }
  const merged = Object.fromEntries(PROJECT_FEATURES.map(feature => [feature.key, storedFeatureValue(current, feature.key)])) as Record<ProjectFeatureKey, boolean>;
  for (const [key, value] of entries) merged[key as ProjectFeatureKey] = value as boolean;
  for (const feature of PROJECT_FEATURES) {
    if (merged[feature.key] && missingDependencies(merged, feature.key).length > 0) {
      return { ok: false, error: `${feature.label} cannot be on: ${describeDependency(feature.key)}` };
    }
  }
  return { ok: true, features: merged };
};

/** One audit entry per feature whose value changes. */
export const featureChanges = (current: ProjectFeatureMap | null | undefined, next: Record<ProjectFeatureKey, boolean>) =>
  PROJECT_FEATURES
    .map(feature => ({ feature: feature.key, oldValue: storedFeatureValue(current, feature.key), newValue: next[feature.key] }))
    .filter(change => change.oldValue !== change.newValue);

// ---- Where each feature lives ----

/** Pages (App tabs). A tab listed with several features shows when any is on. */
export const TAB_FEATURES: Record<string, ProjectFeatureKey[]> = {
  scripts: ['scriptGenerator'],
  record_play: ['webRecordPlay', 'mobileRecordPlay'],
  mobile_testing: ['mobileRecordPlay'],
  api: ['apiTesting'],
  performance: ['performanceApi'],
  web_performance: ['webPerformance'],
  ui_testing: ['uiTesting'],
  execution_scripts: ['scriptExecution'],
  execution_api: ['apiExecution'],
  execution_performance: ['performanceExecution'],
  reports: ['reports'],
  settings_jira: ['jiraIntegration'],
  settings_github: ['githubIntegration'],
  settings_slack: ['slackIntegration']
};

export const isTabAllowed = (features: ProjectFeatureMap | null | undefined, tab: string): boolean => {
  const keys = TAB_FEATURES[tab];
  return !keys || keys.some(key => isProjectFeatureEnabled(features, key));
};

/** Server routes. `exact` matches only that path; otherwise the path and anything below it. */
export const ROUTE_FEATURES: Array<{ path: string; feature: ProjectFeatureKey; exact?: boolean }> = [
  { path: '/api/automation/locator-inventory', feature: 'scriptGenerator' },
  { path: '/api/start-recording', feature: 'webRecordPlay' },
  { path: '/api/stop-recording', feature: 'webRecordPlay' },
  { path: '/api/record-event', feature: 'webRecordPlay' },
  { path: '/api/record-play', feature: 'webRecordPlay' },
  // Only new runs; OTP entry and closing a running session stay open.
  { path: '/api/run-playback', feature: 'webRecordPlay', exact: true },
  { path: '/api/parse-playwright', feature: 'webRecordPlay' },
  { path: '/api/capture-step-screenshot', feature: 'webRecordPlay' },
  { path: '/api/recorder/download-extension', feature: 'webRecordPlay' },
  { path: '/api/mobile', feature: 'mobileRecordPlay' },
  { path: '/api/mobile-testing', feature: 'mobileRecordPlay' },
  { path: '/api/jmeter-performance', feature: 'performanceApi' },
  { path: '/api/functional-test', feature: 'performanceApi' },
  { path: '/api/website-performance', feature: 'webPerformance' },
  { path: '/api/web-performance', feature: 'webPerformance' },
  { path: '/api/capture-figma-url', feature: 'uiTesting' },
  { path: '/api/extract-video-frames', feature: 'uiTesting' },
  { path: '/api/integration/jira', feature: 'jiraIntegration' },
  { path: '/api/integration/github', feature: 'githubIntegration' },
  { path: '/api/integration/slack', feature: 'slackIntegration' }
];

export const featureForRoute = (path: string): ProjectFeatureKey | null => {
  const clean = String(path || '').split('?')[0].replace(/\/+$/, '');
  for (const route of ROUTE_FEATURES) {
    if (clean === route.path) return route.feature;
    if (!route.exact && clean.startsWith(`${route.path}/`)) return route.feature;
  }
  return null;
};

/** AI functions sent to /api/gemini/call. Functions used by core pages are not listed. */
const AI_FUNCTION_FEATURES: Record<string, ProjectFeatureKey> = {
  generateAutomationScript: 'scriptGenerator',
  generateFinalPomScript: 'scriptGenerator',
  refineAutomationScript: 'scriptGenerator',
  appendToAutomationScript: 'scriptGenerator',
  planScriptMigration: 'scriptGenerator',
  convertScriptMigrationBatch: 'scriptGenerator',
  webRecordAndPlay: 'webRecordPlay',
  suggestFlowLocatorHealing: 'webRecordPlay',
  generateMobileTestCases: 'mobileRecordPlay',
  generateMobileTestCasesFromBRD: 'mobileRecordPlay',
  generateAppiumScript: 'mobileRecordPlay',
  generateMobileScript: 'mobileRecordPlay',
  mobileRecordAndPlay: 'mobileRecordPlay',
  performUITesting: 'uiTesting',
  performFigmaDesignReview: 'uiTesting',
  correctFigmaDesignIssues: 'uiTesting',
  correctUIIssues: 'uiTesting',
  compareAppAndFigmaUI: 'uiTesting',
  correctUIComparisonDiscrepancies: 'uiTesting',
  generateScenariosFromApiResponse: 'apiTesting',
  generateApiTestSuite: 'apiTesting',
  generateApiTestCases: 'apiTesting',
  generateApiPerformanceScenarios: 'performanceApi',
  generateJMeterArtifacts: 'performanceApi',
  generateJmxScript: 'performanceApi',
  analyzeApiPerformanceResults: 'performanceApi',
  analyzePerformanceResults: 'performanceApi',
  generatePerformanceReport: 'performanceApi',
  generatePerformanceScenarios: 'webPerformance',
  generateWebPerformanceAnalysis: 'webPerformance',
  webPerformanceTesting: 'webPerformance'
};

export const featureForAiFunction = (functionName: unknown, args?: any[]): ProjectFeatureKey | null => {
  const name = String(functionName || '');
  if (name === 'generateFlowAutomationProject') {
    const flow = args?.[0];
    return flow?.platform === 'mobile' || args?.[1] === 'Appium' ? 'mobileRecordPlay' : 'webRecordPlay';
  }
  return AI_FUNCTION_FEATURES[name] || null;
};

export const FEATURE_DISABLED_CODE = 'FEATURE_DISABLED';
export const featureDisabledBody = (feature: ProjectFeatureKey) => ({
  error: FEATURE_DISABLED_CODE,
  feature,
  message: `${getProjectFeature(feature).label} is not enabled for this project.`
});
