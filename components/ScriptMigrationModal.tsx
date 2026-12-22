import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight, X, Upload, Folder, FileCode, Loader2, CheckCircle2, AlertTriangle, ChevronDown, ChevronRight, Info
} from 'lucide-react';
import { toast } from 'sonner';
import { AutomationScript } from '../types';
import { runScriptMigration, MigrationResult, MigrationProgress } from '../services/scriptMigrationService';
import {
  MigrationFile,
  MAX_MIGRATION_SOURCE_CHARS,
  MIGRATION_LANGUAGES,
  MIGRATION_SOURCES,
  MIGRATION_TARGETS,
  isSameStack,
  languagesForTarget,
  ResolvedScriptSource,
  totalSourceChars,
} from '../utils/scriptMigration';
import { detectSourceStack, expandZipEntries, isGeneratedFile, readUploadEntries } from '../utils/migrationUpload';

interface ScriptMigrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Repository scripts (saved and draft) that can be migrated. */
  scripts: AutomationScript[];
  /** Reads a repository script's real source files from every store that may hold them. */
  resolveSourceFiles: (script: AutomationScript) => Promise<ResolvedScriptSource>;
  /** Checks credits before any AI work. Returns false to abort. */
  onBeforeMigrate: () => Promise<boolean>;
  /** Charges 100 credits once, on click, before any AI work. Returns false if the charge failed. */
  onChargeMigration: () => Promise<boolean>;
  /** Receives the migrated suite as a draft script. */
  onMigrated: (draft: AutomationScript, result: MigrationResult, openSave: boolean) => void;
  buildDraft: (input: {
    result: MigrationResult;
    sourceScript: AutomationScript | null;
    sourceLabel: string;
    source: { tool: string; language: string };
    target: { tool: string; language: string };
  }) => AutomationScript;
}

const normalizeSourceTool = (tool: string): string => {
  const match = MIGRATION_SOURCES.find(option => option.toLowerCase() === String(tool || '').toLowerCase());
  return match || (String(tool || '').toLowerCase().includes('bdd') ? `${String(tool).split(' ')[0]} (BDD/Cucumber)` : tool) || 'Selenium';
};

export const ScriptMigrationModal: React.FC<ScriptMigrationModalProps> = ({
  isOpen, onClose, scripts, resolveSourceFiles, onBeforeMigrate, onChargeMigration, onMigrated, buildDraft
}) => {
  const [sourceMode, setSourceMode] = useState<'repository' | 'upload'>('repository');
  const [selectedScriptId, setSelectedScriptId] = useState('');
  const [uploadedFiles, setUploadedFiles] = useState<MigrationFile[]>([]);
  const [uploadLabel, setUploadLabel] = useState('');
  const [skippedUploads, setSkippedUploads] = useState<string[]>([]);
  const [isReadingUpload, setIsReadingUpload] = useState(false);
  const [sourceTool, setSourceTool] = useState('Selenium');
  const [sourceLanguage, setSourceLanguage] = useState('Java');
  const [targetTool, setTargetTool] = useState('Playwright');
  const [targetLanguage, setTargetLanguage] = useState('TypeScript');
  const [instructions, setInstructions] = useState('');
  const [isMigrating, setIsMigrating] = useState(false);
  const [progress, setProgress] = useState<MigrationProgress | null>(null);
  const [result, setResult] = useState<MigrationResult | null>(null);
  const [draft, setDraft] = useState<AutomationScript | null>(null);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const migrationLockRef = useRef(false);

  // Web UI suites only: mobile (Appium) and API suites have no web-framework equivalent.
  const migratableScripts = useMemo(() => scripts.filter(script =>
    script.platform !== 'mobile' &&
    !/appium|restassured/i.test(String(script.tool || '')) &&
    ((script.files && script.files.length > 0) || String(script.content || '').trim())
  ), [scripts]);

  const selectedScript = migratableScripts.find(script => script.id === selectedScriptId) || null;

  // Repository scripts are resolved asynchronously: their code may live in the
  // script record, a backup or the payload store rather than in `files`.
  const [resolvedSource, setResolvedSource] = useState<ResolvedScriptSource | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const resolveTokenRef = useRef(0);
  useEffect(() => {
    if (sourceMode !== 'repository' || !selectedScript) {
      setResolvedSource(null);
      setIsResolving(false);
      return;
    }
    const token = ++resolveTokenRef.current;
    setIsResolving(true);
    setResolvedSource(null);
    resolveSourceFiles(selectedScript)
      .then(source => { if (resolveTokenRef.current === token) setResolvedSource(source); })
      .catch(() => { if (resolveTokenRef.current === token) setResolvedSource({ files: [], missingPaths: [] }); })
      .finally(() => { if (resolveTokenRef.current === token) setIsResolving(false); });
    // Re-resolve only when the selected script itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMode, selectedScript?.id]);

  const sourceFiles: MigrationFile[] = sourceMode === 'repository' ? (resolvedSource?.files || []) : uploadedFiles;
  const missingSourcePaths = sourceMode === 'repository' ? (resolvedSource?.missingPaths || []) : [];

  // Per-file selection. Whenever the source changes every file is selected,
  // except uploaded reports and logs; only selected files are migrated.
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [showGenerated, setShowGenerated] = useState(false);
  const sourceKey = sourceFiles.map(file => file.path).join('\n');
  const generatedPaths = useMemo(() => new Set(
    sourceMode === 'upload' ? uploadedFiles.filter(isGeneratedFile).map(file => file.path) : []
  ), [sourceMode, uploadedFiles]);
  useEffect(() => {
    setSelectedPaths(new Set(sourceFiles.filter(file => !generatedPaths.has(file.path)).map(file => file.path)));
    setCollapsedFolders(new Set());
    setShowGenerated(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);
  const selectedFiles = sourceFiles.filter(file => selectedPaths.has(file.path));
  const selectedChars = totalSourceChars(selectedFiles);
  const isTooLarge = selectedChars > MAX_MIGRATION_SOURCE_CHARS;
  const scriptFiles = sourceFiles.filter(file => !generatedPaths.has(file.path));
  const generatedFiles = sourceFiles.filter(file => generatedPaths.has(file.path));
  const selectedScriptCount = scriptFiles.filter(file => selectedPaths.has(file.path)).length;
  const selectedGeneratedCount = selectedFiles.length - selectedScriptCount;
  const filesByFolder = useMemo(() => {
    const groups = new Map<string, MigrationFile[]>();
    sourceFiles.filter(file => !generatedPaths.has(file.path)).forEach(file => {
      const slash = file.path.lastIndexOf('/');
      const folder = slash > 0 ? file.path.slice(0, slash) : '';
      groups.set(folder, [...(groups.get(folder) || []), file]);
    });
    return Array.from(groups.entries()).sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  // Repository scripts grouped by their repository folder for the picker.
  const scriptsByFolder = useMemo(() => {
    const groups = new Map<string, AutomationScript[]>();
    migratableScripts.forEach(script => {
      const folder = String(script.folderName || '').trim() || 'General Scripts';
      groups.set(folder, [...(groups.get(folder) || []), script]);
    });
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [migratableScripts]);

  const sameStack = isSameStack({ tool: sourceTool, language: sourceLanguage }, { tool: targetTool, language: targetLanguage });
  const canMigrate = selectedFiles.length > 0 && !isTooLarge && !sameStack && !isMigrating && !isResolving && !isReadingUpload;

  if (!isOpen) return null;

  const resetResult = () => { setResult(null); setDraft(null); setExpandedFile(null); };

  const handleSelectScript = (id: string) => {
    setSelectedScriptId(id);
    resetResult();
    const script = migratableScripts.find(item => item.id === id);
    if (script) {
      setSourceTool(normalizeSourceTool(String(script.framework || script.tool || 'Selenium')));
      setSourceLanguage(String(script.language || 'Java'));
    }
  };

  // Takes a plain array: the browser empties the input's own FileList as soon as
  // the input is cleared, which happens while these files are still being read.
  const readFiles = async (picked: File[]) => {
    if (picked.length === 0) return;
    setIsReadingUpload(true);
    try {
      const entries = await expandZipEntries(picked.map(file => ({
        path: file.webkitRelativePath || file.name,
        read: () => file.arrayBuffer()
      })));
      const { files, rootFolder, skipped } = await readUploadEntries(entries);
      if (files.length === 0) {
        toast.error(skipped.length > 0
          ? `No script code found. These files cannot be migrated: ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ` +${skipped.length - 3} more` : ''}.`
          : 'No script files found. Choose your test scripts, the folder that contains them, or a .zip of it.');
        return;
      }
      setUploadedFiles(files);
      setSkippedUploads(skipped);
      setUploadLabel(rootFolder || (picked.length === 1 ? picked[0].name : 'Uploaded scripts'));
      const detected = detectSourceStack(files);
      if (detected.tool) setSourceTool(detected.tool);
      if (detected.language) setSourceLanguage(detected.language);
      resetResult();
    } catch (err: any) {
      toast.error(`Upload failed: ${err?.message || 'the files could not be read.'}`);
    } finally {
      setIsReadingUpload(false);
    }
  };

  const handleTargetTool = (tool: string) => {
    setTargetTool(tool);
    const languages = languagesForTarget(tool);
    if (!languages.includes(targetLanguage)) setTargetLanguage(languages[0]);
    resetResult();
  };

  const handleMigrate = async () => {
    if (!canMigrate || migrationLockRef.current) return;
    migrationLockRef.current = true;
    setIsMigrating(true);
    resetResult();
    try {
      if (!(await onBeforeMigrate())) return;
      // 100 credits are charged once, on click, before any AI work starts.
      if (!(await onChargeMigration())) return;
      const source = { tool: sourceTool, language: sourceLanguage };
      const target = { tool: targetTool, language: targetLanguage };
      const migration = await runScriptMigration({
        sourceFiles: selectedFiles,
        source,
        target,
        instructions: instructions.trim() || undefined,
        onProgress: setProgress,
      });
      const sourceLabel = sourceMode === 'repository' ? (selectedScript?.title || 'Script') : (uploadLabel || 'Uploaded scripts');
      const newDraft = buildDraft({ result: migration, sourceScript: sourceMode === 'repository' ? selectedScript : null, sourceLabel, source: migration.plan.detectedSource, target });
      setResult(migration);
      setDraft(newDraft);
      onMigrated(newDraft, migration, false);
      if (migration.missingTests.length > 0 || migration.missingFiles.length > 0) {
        toast.warning('Migration finished with gaps. Review the report before saving.');
      } else {
        toast.success(`Migrated to ${targetTool} (${targetLanguage}). All ${migration.plan.tests.length} test(s) preserved.`);
      }
    } catch (err: any) {
      toast.error(`Migration failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsMigrating(false);
      setProgress(null);
      migrationLockRef.current = false;
    }
  };

  const handleClose = () => {
    if (isMigrating) return;
    resetResult();
    onClose();
  };

  const preserved = result ? result.plan.tests.length - result.missingTests.length : 0;
  const selectClass = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:border-violet-400 disabled:opacity-60';

  return (
    <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="script-migration-title">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-violet-50 border border-violet-200 flex items-center justify-center text-violet-600">
              <ArrowLeftRight size={18} />
            </div>
            <div>
              <h2 id="script-migration-title" className="text-sm font-black uppercase tracking-wider text-slate-900">Script Migration</h2>
              <p className="text-[11px] text-slate-500 font-medium">Convert an automation suite to another framework while keeping its tests and flow.</p>
            </div>
          </div>
          <button type="button" onClick={handleClose} disabled={isMigrating} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer disabled:opacity-40" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="px-6 py-5 space-y-5 overflow-y-auto">
          {/* Source */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">1. Source script</h3>
              <div className="flex bg-slate-100 rounded-lg p-0.5 text-[10px] font-black uppercase">
                {(['repository', 'upload'] as const).map(mode => (
                  <button key={mode} type="button" disabled={isMigrating}
                    onClick={() => { setSourceMode(mode); resetResult(); }}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${sourceMode === mode ? 'bg-white text-violet-700 shadow-2xs' : 'text-slate-500'}`}>
                    {mode === 'repository' ? 'From repository' : 'Upload files'}
                  </button>
                ))}
              </div>
            </div>

            {sourceMode === 'repository' ? (
              <select value={selectedScriptId} onChange={e => handleSelectScript(e.target.value)} disabled={isMigrating} className={selectClass}>
                <option value="">{migratableScripts.length ? 'Select a script folder and script to migrate...' : 'No web automation scripts in the repository'}</option>
                {scriptsByFolder.map(([folder, folderScripts]) => (
                  <optgroup key={folder} label={`📁 ${folder} (${folderScripts.length})`}>
                    {folderScripts.map(script => (
                      <option key={script.id} value={script.id}>
                        {script.title || 'Untitled script'} — {script.framework || script.tool} / {script.language}{script.isSaved === false ? ' [draft]' : ''}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={isMigrating || isReadingUpload} onClick={() => fileInputRef.current?.click()} className="px-3 py-2 border border-slate-200 rounded-xl text-[11px] font-black uppercase text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer">
                  <Upload size={13} /> Files
                </button>
                <button type="button" disabled={isMigrating || isReadingUpload} onClick={() => folderInputRef.current?.click()} className="px-3 py-2 border border-slate-200 rounded-xl text-[11px] font-black uppercase text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer">
                  <Folder size={13} /> Folder
                </button>
                <span className="text-[11px] text-slate-500 font-medium">{isReadingUpload ? 'Reading files...' : uploadLabel ? `${uploadLabel} • ${uploadedFiles.length} file(s)` : 'No files selected. You can also choose a .zip file.'}</span>
                <input ref={fileInputRef} type="file" multiple className="hidden"
                  onChange={e => { void readFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
                <input ref={folderInputRef} type="file" multiple className="hidden"
                  // @ts-ignore non-standard directory selection attributes
                  webkitdirectory="true" directory="true"
                  onChange={e => { void readFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
              </div>
            )}

            {isResolving && (
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Loader2 size={12} className="animate-spin" /> Reading the script's source files...
              </p>
            )}
            {!isResolving && sourceFiles.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between px-3 py-2 bg-slate-50 border-b border-slate-200">
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                    <FileCode size={12} /> Files to migrate — {selectedScriptCount} of {scriptFiles.length} selected
                  </span>
                  <div className="flex items-center gap-3 text-[11px] font-bold">
                    <button type="button" disabled={isMigrating}
                      onClick={() => { setSelectedPaths(new Set(scriptFiles.map(file => file.path))); resetResult(); }}
                      className="text-violet-700 hover:text-violet-900 cursor-pointer disabled:opacity-50">Select all</button>
                    <button type="button" disabled={isMigrating}
                      onClick={() => { setSelectedPaths(new Set()); resetResult(); }}
                      className="text-slate-500 hover:text-slate-800 cursor-pointer disabled:opacity-50">Clear</button>
                  </div>
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                  {filesByFolder.map(([folder, files]) => {
                    const selectedInFolder = files.filter(file => selectedPaths.has(file.path)).length;
                    const allSelected = selectedInFolder === files.length;
                    const isCollapsed = collapsedFolders.has(folder);
                    const toggleFolder = () => {
                      setSelectedPaths(previous => {
                        const next = new Set(previous);
                        files.forEach(file => (allSelected ? next.delete(file.path) : next.add(file.path)));
                        return next;
                      });
                      resetResult();
                    };
                    return (
                      <div key={folder || '(root)'}>
                        <div className="flex items-center gap-2 px-3 py-1.5 bg-white">
                          <button type="button" onClick={() => setCollapsedFolders(previous => {
                              const next = new Set(previous);
                              next.has(folder) ? next.delete(folder) : next.add(folder);
                              return next;
                            })}
                            className="text-slate-400 hover:text-slate-700 cursor-pointer" aria-label={isCollapsed ? `Expand ${folder || 'root'}` : `Collapse ${folder || 'root'}`}>
                            {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          </button>
                          <input type="checkbox" checked={allSelected} disabled={isMigrating}
                            ref={element => { if (element) element.indeterminate = selectedInFolder > 0 && !allSelected; }}
                            onChange={toggleFolder} className="accent-violet-600 cursor-pointer" aria-label={`Select all files in ${folder || 'root'}`} />
                          <Folder size={13} className="text-violet-500" />
                          <span className="text-[11px] font-bold text-slate-700">{folder || '(root)'}</span>
                          <span className="text-[10px] text-slate-400">{selectedInFolder}/{files.length}</span>
                        </div>
                        {!isCollapsed && files.map(file => (
                          <label key={file.path} className="flex items-center gap-2 pl-10 pr-3 py-1 hover:bg-violet-50/50 cursor-pointer">
                            <input type="checkbox" checked={selectedPaths.has(file.path)} disabled={isMigrating}
                              onChange={() => {
                                setSelectedPaths(previous => {
                                  const next = new Set(previous);
                                  next.has(file.path) ? next.delete(file.path) : next.add(file.path);
                                  return next;
                                });
                                resetResult();
                              }}
                              className="accent-violet-600 cursor-pointer" />
                            <FileCode size={12} className="text-slate-400 shrink-0" />
                            <span className="text-[11px] font-mono text-slate-700 truncate">{file.path.split('/').pop()}</span>
                            <span className="ml-auto text-[10px] text-slate-400 shrink-0">{file.content.split('\n').length} lines</span>
                          </label>
                        ))}
                      </div>
                    );
                  })}
                </div>
                {selectedFiles.length === 0 && (
                  <p className="px-3 py-2 text-[11px] font-bold text-amber-700 bg-amber-50 border-t border-amber-200">Select at least one file to migrate.</p>
                )}
                {isTooLarge && (
                  <p className="px-3 py-2 text-[11px] font-bold text-rose-700 bg-rose-50 border-t border-rose-200">
                    Too large: {Math.round(selectedChars / 1000).toLocaleString()}K characters selected, the limit is {(MAX_MIGRATION_SOURCE_CHARS / 1000).toLocaleString()}K. Largest files: {[...selectedFiles].sort((a, b) => b.content.length - a.content.length).slice(0, 3).map(file => `${file.path.split('/').pop()} (${Math.round(file.content.length / 1000)}K)`).join(', ')}. Untick files that are not needed.
                  </p>
                )}
                {generatedFiles.length > 0 && (
                  <div className="px-3 py-2 text-[11px] text-slate-500 bg-slate-50 border-t border-slate-200">
                    <div className="flex items-center justify-between gap-3">
                      <span>{selectedGeneratedCount > 0
                        ? `${selectedGeneratedCount} of ${generatedFiles.length} report or log file(s) added.`
                        : `${generatedFiles.length} report or log file(s) left out. They contain no test code.`}</span>
                      <button type="button" aria-expanded={showGenerated} onClick={() => setShowGenerated(value => !value)}
                        className="font-bold text-violet-700 hover:text-violet-900 cursor-pointer shrink-0">{showGenerated ? 'Hide' : 'Show'}</button>
                    </div>
                    {showGenerated && (
                      <div className="mt-2 max-h-32 overflow-y-auto">
                        {generatedFiles.map(file => (
                          <label key={file.path} className="flex items-center gap-2 py-1 cursor-pointer">
                            <input type="checkbox" checked={selectedPaths.has(file.path)} disabled={isMigrating}
                              onChange={() => {
                                setSelectedPaths(previous => {
                                  const next = new Set(previous);
                                  next.has(file.path) ? next.delete(file.path) : next.add(file.path);
                                  return next;
                                });
                                resetResult();
                              }}
                              className="accent-violet-600 cursor-pointer" />
                            <span className="font-mono text-slate-700 truncate">{file.path}</span>
                            <span className="ml-auto text-[10px] text-slate-400 shrink-0">{Math.max(1, Math.round(file.content.length / 1000)).toLocaleString()}K</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {selectedScriptCount > 0 && selectedScriptCount < scriptFiles.length && (
                  <p className="px-3 py-2 text-[11px] text-slate-500 bg-slate-50 border-t border-slate-200">Only the selected files are migrated. Unselected files (for example config or data files a test depends on) will not be converted.</p>
                )}
              </div>
            )}
            {sourceMode === 'upload' && skippedUploads.length > 0 && (
              <p className="text-[11px] font-bold text-amber-700 flex items-start gap-1.5">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                <span>{skippedUploads.length} file(s) are empty or not text and will not be migrated: {skippedUploads.slice(0, 5).join(', ')}{skippedUploads.length > 5 ? ` +${skippedUploads.length - 5} more` : ''}.</span>
              </p>
            )}
            {!isResolving && missingSourcePaths.length > 0 && sourceFiles.length > 0 && (
              <p className="text-[11px] font-bold text-amber-700 flex items-start gap-1.5">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                <span>{missingSourcePaths.length} file(s) have no stored code and will be skipped: {missingSourcePaths.slice(0, 5).join(', ')}{missingSourcePaths.length > 5 ? ` +${missingSourcePaths.length - 5} more` : ''}. Use "Upload files" to include them.</span>
              </p>
            )}
            {!isResolving && sourceMode === 'repository' && selectedScript && sourceFiles.length === 0 && (
              <p className="text-[11px] font-bold text-rose-700 flex items-start gap-1.5">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                <span>The code for this script could not be found in any stored copy (it was saved by an older version that kept only file names). Regenerate the script, or migrate it with "Upload files".</span>
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">Source framework</span>
                <select value={sourceTool} onChange={e => { setSourceTool(e.target.value); resetResult(); }} disabled={isMigrating} className={selectClass}>
                  {Array.from(new Set([sourceTool, ...MIGRATION_SOURCES])).map(tool => <option key={tool} value={tool}>{tool}</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">Source language</span>
                <select value={sourceLanguage} onChange={e => { setSourceLanguage(e.target.value); resetResult(); }} disabled={isMigrating} className={selectClass}>
                  {Array.from(new Set([sourceLanguage, ...MIGRATION_LANGUAGES])).map(lang => <option key={lang} value={lang}>{lang}</option>)}
                </select>
              </label>
            </div>
          </section>

          {/* Target */}
          <section className="space-y-2.5">
            <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-600">2. Target framework</h3>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">Framework</span>
                <select value={targetTool} onChange={e => handleTargetTool(e.target.value)} disabled={isMigrating} className={selectClass}>
                  {MIGRATION_TARGETS.map(target => <option key={target.tool} value={target.tool}>{target.tool}</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">Language</span>
                <select value={targetLanguage} onChange={e => { setTargetLanguage(e.target.value); resetResult(); }} disabled={isMigrating} className={selectClass}>
                  {languagesForTarget(targetTool).map(lang => <option key={lang} value={lang}>{lang}</option>)}
                </select>
              </label>
            </div>
            {sameStack && (
              <p className="text-[11px] font-bold text-amber-700 flex items-center gap-1.5"><AlertTriangle size={12} /> Source and target are the same. Choose a different target framework or language.</p>
            )}
            <label className="block space-y-1">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">Migration instructions (optional)</span>
              <textarea value={instructions} maxLength={1000} rows={2} disabled={isMigrating}
                onChange={e => setInstructions(e.target.value)}
                placeholder="e.g. 'Keep the Page Object Model', 'Use data-testid locators where the source uses ids'"
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-violet-400 resize-none" />
            </label>
          </section>

          {isMigrating && (
            <div className="p-3 bg-violet-50 border border-violet-200 rounded-xl text-xs font-bold text-violet-800 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" />
              <span>{progress?.stage || 'Starting migration...'}</span>
            </div>
          )}

          {/* Result */}
          {result && (
            <section className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                {result.missingTests.length === 0 && result.missingFiles.length === 0 ? (
                  <span className="px-2.5 py-1 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-[11px] font-black flex items-center gap-1.5">
                    <CheckCircle2 size={13} /> Test flow preserved: {preserved}/{result.plan.tests.length} tests
                  </span>
                ) : (
                  <span className="px-2.5 py-1 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg text-[11px] font-black flex items-center gap-1.5">
                    <AlertTriangle size={13} /> {preserved}/{result.plan.tests.length} tests preserved
                  </span>
                )}
                <span className="px-2.5 py-1 bg-slate-100 text-slate-700 rounded-lg text-[11px] font-bold">{result.files.length} file(s) generated</span>
                <span className="px-2.5 py-1 bg-slate-100 text-slate-700 rounded-lg text-[11px] font-bold">
                  {result.plan.detectedSource.tool} ({result.plan.detectedSource.language}) → {targetTool} ({targetLanguage})
                </span>
              </div>
              {(result.plan.detectedSource.tool.toLowerCase() !== sourceTool.toLowerCase() || result.plan.detectedSource.language.toLowerCase() !== sourceLanguage.toLowerCase()) && (
                <p className="text-[11px] text-slate-600 flex items-start gap-1.5"><Info size={12} className="mt-0.5 shrink-0" /> The source code was detected as {result.plan.detectedSource.tool} ({result.plan.detectedSource.language}) and was converted from that.</p>
              )}
              {result.plan.summary && <p className="text-xs text-slate-700 leading-relaxed">{result.plan.summary}</p>}

              {[
                { title: 'Missing tests (not found in the migrated suite)', items: result.missingTests.map(test => `${test.sourceTitle} (${test.sourcePath})`), tone: 'text-rose-700' },
                { title: 'Planned files not produced', items: result.missingFiles, tone: 'text-rose-700' },
                { title: 'Source files not migrated', items: result.unmappedSources, tone: 'text-rose-700' },
                { title: 'Not migrated 1:1 (review these)', items: Array.from(new Set([...result.unsupported, ...result.plan.risks])), tone: 'text-amber-700' },
                { title: 'Key API conversions', items: result.plan.apiMappings, tone: 'text-slate-600' },
              ].filter(group => group.items.length > 0).map(group => (
                <div key={group.title}>
                  <h4 className="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">{group.title}</h4>
                  <ul className={`list-disc list-inside text-[11px] space-y-0.5 ${group.tone}`}>
                    {group.items.slice(0, 20).map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
              ))}

              <div>
                <h4 className="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Migrated files</h4>
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {result.files.map(file => (
                    <div key={file.path}>
                      <button type="button" onClick={() => setExpandedFile(expandedFile === file.path ? null : file.path)}
                        className="w-full px-3 py-2 flex items-center gap-2 text-left text-[11px] font-mono font-bold text-slate-700 hover:bg-slate-50 cursor-pointer">
                        {expandedFile === file.path ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        {file.path}
                      </button>
                      {expandedFile === file.path && (
                        <pre className="px-3 pb-3 text-[11px] leading-relaxed text-slate-800 bg-slate-50 overflow-x-auto max-h-72">{file.content}</pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between gap-3">
          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
            {result ? 'Added to the repository as a draft' : '100 credits are charged when you click Migrate script'}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={handleClose} disabled={isMigrating} className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-black uppercase text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50">
              {result ? 'Close' : 'Cancel'}
            </button>
            {result && draft ? (
              <button type="button" onClick={() => { onMigrated(draft, result, true); resetResult(); onClose(); }}
                className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer">
                <CheckCircle2 size={14} /> Save to repository
              </button>
            ) : (
              <button type="button" onClick={handleMigrate} disabled={!canMigrate}
                className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
                {isMigrating ? <Loader2 size={14} className="animate-spin" /> : <ArrowLeftRight size={14} />}
                {isMigrating ? 'Migrating...' : 'Migrate script'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
