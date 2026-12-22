import React from 'react';
import { Lock } from 'lucide-react';
import { TAB_FEATURES, getProjectFeature } from '../utils/projectFeatures';

interface Props {
  tab: string;
  projectName?: string;
  onGoToDashboard: () => void;
}

/** Shown when a page for a switched-off feature is opened directly. */
export const FeatureDisabledPage: React.FC<Props> = ({ tab, projectName, onGoToDashboard }) => {
  const labels = (TAB_FEATURES[tab] || []).map(key => getProjectFeature(key).label);
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] bg-white rounded-[3rem] border border-slate-100 shadow-sm p-12 text-center">
      <div className="w-20 h-20 bg-slate-100 rounded-full flex items-center justify-center text-slate-500 mb-6">
        <Lock size={36} />
      </div>
      <h2 className="text-xl font-black text-slate-800 uppercase tracking-tight mb-3">This feature is not enabled for this project</h2>
      <p className="text-sm text-slate-500 max-w-md mb-8">
        {labels.length ? <><strong>{labels.join(' / ')}</strong> is switched off</> : 'This page is switched off'}
        {projectName ? <> for <strong>{projectName}</strong></> : null}. Its existing data is kept. Ask a Super Admin to turn it on in Edit Project.
      </p>
      <button
        onClick={onGoToDashboard}
        className="px-10 py-4 bg-indigo-600 text-white rounded-2xl font-black text-xs uppercase tracking-widest hover:bg-indigo-700"
      >
        Go to Dashboard
      </button>
    </div>
  );
};

export default FeatureDisabledPage;
