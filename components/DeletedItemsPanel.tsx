import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import { APP_ENVIRONMENT } from '../utils/appEnvironment';
import type { HiddenItem } from '../utils/projectEnvironmentVisibility';

const LISTS_BY_TAB: Record<string, string[]> = {
  ai_user_generator: ['userStories'],
  scenarios: ['scenarios'],
  cases: ['scenarios'],
  manual: ['manualTestCases'],
  scripts: ['scenarios', 'automationScripts', 'automationFolders'],
  record_play: ['recordedFlows', 'uploadVideoFlows', 'automationScripts', 'automationFolders'],
  mobile_testing: ['recordedFlows', 'uploadVideoFlows', 'automationScripts', 'automationFolders'],
  api: ['apiWorkspaces', 'apiScenarios', 'apiHistory'],
  execution_api: ['apiTestSuites'],
  performance: ['performanceScripts'],
  ui_testing: ['uiTestingFolders', 'uiTestingReports', 'uiTestingInputs', 'figmaDesignReviews', 'uiComparisonReports']
};

interface DeletedItemsPanelProps {
  tab: string;
  items: HiddenItem[];
  onRestore: (itemIds: string[]) => Promise<void>;
}

/** Lists this page's items that were deleted in this environment, with Restore. */
export const DeletedItemsPanel: React.FC<DeletedItemsPanelProps> = ({ tab, items, onRestore }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const pageItems = items.filter(item => LISTS_BY_TAB[tab]?.includes(item.list));
  if (pageItems.length === 0) return null;

  const restore = async (restored: HiddenItem[]) => {
    setIsRestoring(true);
    try {
      await onRestore(restored.flatMap(item => item.restoreIds));
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <section className="mb-6 bg-amber-50 border border-amber-200 rounded-2xl px-6 py-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen(open => !open)} className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-amber-900">
          <Trash2 size={15} />
          Deleted in {APP_ENVIRONMENT || 'this environment'} ({pageItems.length})
          {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {isOpen && (
          <button type="button" disabled={isRestoring} onClick={() => restore(pageItems)} className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-[11px] font-black uppercase tracking-widest hover:bg-emerald-700 disabled:opacity-50">
            Restore all
          </button>
        )}
      </div>
      {isOpen && (
        <div className="max-h-72 overflow-y-auto space-y-2">
          <p className="text-xs text-amber-800">These are hidden here only. Deleting or restoring does not change the other environment.</p>
          {pageItems.map(item => (
            <div key={item.id} className="flex items-center justify-between gap-4 bg-white rounded-xl px-4 py-2.5 border border-amber-100">
              <p className="min-w-0 truncate text-xs font-bold text-slate-700"><span className="text-amber-700">{item.kind}:</span> {item.title}</p>
              <button type="button" disabled={isRestoring} onClick={() => restore([item])} className="shrink-0 text-[11px] font-black uppercase tracking-widest text-emerald-700 hover:text-emerald-900 disabled:opacity-50">
                Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
