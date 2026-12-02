import { planScriptMigration, convertScriptMigrationBatch } from '../geminiService';
import {
  MigrationFile,
  MigrationPlan,
  MigrationPlanTest,
  MigrationStack,
  MAX_MIGRATION_SOURCE_CHARS,
  findMissingTargetFiles,
  findMissingTests,
  isSameStack,
  mergeConvertedFiles,
  normalizePath,
  planConversionBatches,
  totalSourceChars,
  unmappedSourceFiles,
} from '../utils/scriptMigration';

export interface MigrationResult {
  plan: MigrationPlan;
  files: MigrationFile[];
  notes: string[];
  unsupported: string[];
  /** Source tests that are still missing from the migrated suite after repair. */
  missingTests: MigrationPlanTest[];
  /** Planned target files that were never produced. */
  missingFiles: string[];
  /** Source files the plan did not map (reported, not silently dropped). */
  unmappedSources: string[];
}

export interface MigrationProgress {
  stage: string;
  current: number;
  total: number;
}

/**
 * Runs a complete Script Migration in the browser: plan → batched conversion →
 * flow-preservation verification → one targeted repair pass. AI requests are
 * sent with skipCreditLogging; the caller charges once for the whole migration.
 */
export async function runScriptMigration(options: {
  sourceFiles: MigrationFile[];
  source: MigrationStack;
  target: MigrationStack;
  instructions?: string;
  onProgress?: (progress: MigrationProgress) => void;
}): Promise<MigrationResult> {
  const sourceFiles = options.sourceFiles
    .map(file => ({ path: String(file.path || '').replace(/\\/g, '/'), content: String(file.content ?? '') }))
    .filter(file => file.path && file.content.trim());
  if (sourceFiles.length === 0) throw new Error('The selected script has no readable source files to migrate.');
  if (isSameStack(options.source, options.target)) {
    throw new Error('Source and target framework/language are the same. Choose a different target.');
  }
  if (totalSourceChars(sourceFiles) > MAX_MIGRATION_SOURCE_CHARS) {
    throw new Error(`This suite is too large to migrate at once (over ${Math.round(MAX_MIGRATION_SOURCE_CHARS / 1000)}K characters). Migrate it in smaller folders.`);
  }

  const base = { sourceFiles, source: options.source, target: options.target, instructions: options.instructions, skipCreditLogging: true };
  const report = (stage: string, current: number, total: number) => options.onProgress?.({ stage, current, total });

  report('Analyzing source suite and planning the migration...', 0, 1);
  const plan = await planScriptMigration(base);
  // Convert from what the code actually is, not only what the user declared.
  if (isSameStack(plan.detectedSource, options.target)) {
    throw new Error(`The source code is already ${plan.detectedSource.tool} (${plan.detectedSource.language}). Choose a different target.`);
  }
  base.source = plan.detectedSource;

  const batches = planConversionBatches(plan, sourceFiles);
  const totalSteps = batches.length + 1;
  let files: MigrationFile[] = [];
  const notes: string[] = [];
  const unsupported: string[] = [];

  const convert = async (targetPaths: string[], repairNotes?: string) => {
    // One retry per batch absorbs a transient model or network failure.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await convertScriptMigrationBatch({ ...base, plan, targetPaths, repairNotes });
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
    throw new Error('Conversion failed.');
  };

  for (let index = 0; index < batches.length; index++) {
    report(`Converting files (batch ${index + 1} of ${batches.length})...`, index + 1, totalSteps);
    const result = await convert(batches[index]);
    files = mergeConvertedFiles(files, result.files);
    notes.push(...result.notes);
    unsupported.push(...result.unsupported);
  }

  // Verify that every original test and planned file exists; repair gaps once.
  let missingTests = findMissingTests(plan, files);
  let missingFiles = findMissingTargetFiles(plan, files);
  if (missingTests.length > 0 || missingFiles.length > 0) {
    report('Verifying test flow and repairing gaps...', totalSteps, totalSteps);
    const repairTargets = Array.from(new Set([...missingTests.map(test => test.targetPath), ...missingFiles]));
    const repairNotes = [
      missingTests.length
        ? `These source tests are missing from the migrated files and must be present with exactly these names (return each affected file COMPLETE, keeping the tests already converted): ${missingTests.map(test => `"${test.targetTestName}" in ${test.targetPath} (source: "${test.sourceTitle}" in ${test.sourcePath})`).join('; ')}.`
        : '',
      missingFiles.length ? `These planned files were not produced: ${missingFiles.join(', ')}.` : '',
    ].filter(Boolean).join('\n');
    try {
      const repaired = await convert(repairTargets, repairNotes);
      files = mergeConvertedFiles(files, repaired.files);
      notes.push(...repaired.notes);
      unsupported.push(...repaired.unsupported);
    } catch (repairErr) {
      console.warn('[ScriptMigration] Repair pass notice:', repairErr);
    }
    missingTests = findMissingTests(plan, files);
    missingFiles = findMissingTargetFiles(plan, files);
  }

  // Order output: config/infrastructure, then pages/helpers, then tests.
  const testPaths = new Set(plan.tests.map(test => normalizePath(test.targetPath)));
  const infraPaths = new Set(plan.newFiles.map(file => normalizePath(file.targetPath)));
  const rank = (file: MigrationFile) => (infraPaths.has(normalizePath(file.path)) ? 0 : testPaths.has(normalizePath(file.path)) ? 2 : 1);
  files.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));

  return {
    plan,
    files,
    notes: Array.from(new Set(notes)),
    unsupported: Array.from(new Set(unsupported)),
    missingTests,
    missingFiles,
    unmappedSources: unmappedSourceFiles(plan, sourceFiles).map(file => file.path),
  };
}
