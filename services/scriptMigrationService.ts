import { planScriptMigration, convertScriptMigrationBatch } from '../geminiService';
import {
  MigrationFile,
  MigrationPlan,
  MigrationPlanTest,
  MigrationStack,
  MAX_MIGRATION_SOURCE_CHARS,
  conversionContext,
  copyUnchangedFiles,
  findMissingTargetFiles,
  findMissingTests,
  isSameStack,
  mergeConvertedFiles,
  mergeMigrationPlans,
  normalizePath,
  planConversionBatches,
  planningChunks,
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

/** Conversion requests running at the same time. */
const PARALLEL_BATCHES = 3;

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
    throw new Error(`This suite is too large to migrate at once (over ${Math.round(MAX_MIGRATION_SOURCE_CHARS / 1000)}K characters). Untick files that are not needed, or migrate it in smaller folders.`);
  }

  const base = { source: options.source, target: options.target, instructions: options.instructions, skipCreditLogging: true, allSourcePaths: sourceFiles.map(file => file.path) };
  const report = (stage: string, current: number, total: number) => options.onProgress?.({ stage, current, total });

  const chunks = planningChunks(sourceFiles);
  const plans: MigrationPlan[] = [];
  const planPart = async (part: MigrationFile[]): Promise<void> => {
    try {
      const soFar = plans.length ? mergeMigrationPlans(plans) : null;
      plans.push(await planScriptMigration({ ...base, sourceFiles: part, plannedSoFar: soFar ? { fileMap: soFar.fileMap, newFiles: soFar.newFiles } : undefined }));
    } catch (err: any) {
      // A part with very many tests can overflow the answer: plan it in halves.
      if (part.length < 2 || !/unreadable/i.test(String(err?.message || ''))) throw err;
      const middle = Math.ceil(part.length / 2);
      await planPart(part.slice(0, middle));
      await planPart(part.slice(middle));
    }
  };
  for (let index = 0; index < chunks.length; index++) {
    report(chunks.length === 1
      ? 'Analyzing source suite and planning the migration...'
      : `Analyzing a large suite (part ${index + 1} of ${chunks.length})...`, index, chunks.length);
    await planPart(chunks[index]);
  }
  const plan = mergeMigrationPlans(plans);
  // Convert from what the code actually is, not only what the user declared.
  if (isSameStack(plan.detectedSource, options.target)) {
    throw new Error(`The source code is already ${plan.detectedSource.tool} (${plan.detectedSource.language}). Choose a different target.`);
  }
  base.source = plan.detectedSource;

  // Feature files and test data that need no change are copied exactly.
  const copied = copyUnchangedFiles(plan, sourceFiles, options.target, options.instructions);
  const copiedPaths = new Set(copied.map(file => normalizePath(file.path)));
  const toConvert: MigrationPlan = {
    ...plan,
    fileMap: plan.fileMap.filter(entry => !copiedPaths.has(normalizePath(entry.targetPath))),
    newFiles: plan.newFiles.filter(file => !copiedPaths.has(normalizePath(file.targetPath))),
  };
  const batches = planConversionBatches(toConvert, sourceFiles);
  const totalSteps = batches.length + 1;
  let files: MigrationFile[] = mergeConvertedFiles([], copied);
  const notes: string[] = [];
  const unsupported: string[] = [];

  const convert = async (targetPaths: string[], repairNotes?: string) => {
    // One retry per batch absorbs a transient model or network failure.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await convertScriptMigrationBatch({ ...base, sourceFiles: conversionContext(plan, sourceFiles, targetPaths), plan, targetPaths, repairNotes });
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
    throw new Error('Conversion failed.');
  };

  // Runs a few batches at a time. One failed batch does not lose the others:
  // its files are missing afterwards, so the repair pass requests them again.
  const runBatches = async (list: string[][], label: string, notesFor?: (targetPaths: string[]) => string) => {
    let next = 0;
    let finished = 0;
    let failed = 0;
    let failedInARow = 0;
    let lastError: unknown = null;
    const worker = async () => {
      while (next < list.length && failedInARow < PARALLEL_BATCHES) {
        const targetPaths = list[next++];
        try {
          const result = await convert(targetPaths, notesFor?.(targetPaths));
          failedInARow = 0;
          files = mergeConvertedFiles(files, result.files);
          notes.push(...result.notes);
          unsupported.push(...result.unsupported);
        } catch (err) {
          failed++;
          failedInARow++;
          lastError = err;
          console.warn('[ScriptMigration] Batch notice:', err);
        }
        finished++;
        report(`${label} (${finished} of ${list.length} parts done)...`, finished, totalSteps);
      }
    };
    report(`${label} (0 of ${list.length} parts done)...`, 0, totalSteps);
    await Promise.all(Array.from({ length: Math.min(PARALLEL_BATCHES, list.length) }, worker));
    return { failed, stopped: failedInARow >= PARALLEL_BATCHES, lastError };
  };

  const firstPass = await runBatches(batches, 'Converting files');
  // Failures in a row mean the AI service is unavailable: stop before charging.
  if (firstPass.stopped || (batches.length > 0 && firstPass.failed === batches.length)) throw firstPass.lastError;

  // Verify that every original test and planned file exists; repair gaps once.
  const lostTests = () => findMissingTests(plan, files).filter(test => !copiedPaths.has(normalizePath(test.targetPath)));
  let missingTests = lostTests();
  let missingFiles = findMissingTargetFiles(plan, files);
  if (missingTests.length > 0 || missingFiles.length > 0) {
    const repairTargets = Array.from(new Set([...missingTests.map(test => test.targetPath), ...missingFiles]));
    const repairPaths = new Set(repairTargets.map(normalizePath));
    const repairBatches = planConversionBatches({
      ...plan,
      fileMap: plan.fileMap.filter(entry => repairPaths.has(normalizePath(entry.targetPath))),
      newFiles: repairTargets.map(targetPath => ({ targetPath, purpose: '' })),
    }, sourceFiles);
    const repairNotesFor = (targetPaths: string[]) => {
      const wanted = new Set(targetPaths.map(normalizePath));
      const tests = missingTests.filter(test => wanted.has(normalizePath(test.targetPath)));
      const absent = missingFiles.filter(path => wanted.has(normalizePath(path)));
      return [
        tests.length
          ? `These source tests are missing from the migrated files and must be present with exactly these names (return each affected file COMPLETE, keeping the tests already converted): ${tests.map(test => `"${test.targetTestName}" in ${test.targetPath} (source: "${test.sourceTitle}" in ${test.sourcePath})`).join('; ')}.`
          : '',
        absent.length ? `These planned files were not produced: ${absent.join(', ')}.` : '',
      ].filter(Boolean).join('\n');
    };
    await runBatches(repairBatches, 'Verifying test flow and repairing gaps', repairNotesFor);
    missingTests = lostTests();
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
