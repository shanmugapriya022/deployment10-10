import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Lock, AlertTriangle, Save } from 'lucide-react';
import {
  PROJECT_FEATURES,
  PROJECT_FEATURE_GROUPS,
  ProjectFeatureKey,
  dependentFeatures,
  describeDependency,
  getProjectFeature,
  missingDependencies,
  storedFeatureValue
} from '../utils/projectFeatures';
import { loadProjectFeatures, saveProjectFeatures } from '../services/projectFeaturesClient';

type Draft = Record<ProjectFeatureKey, boolean>;

const defaultsDraft = (): Draft =>
  Object.fromEntries(PROJECT_FEATURES.map(feature => [feature.key, feature.default])) as Draft;

const toDraft = (saved: Partial<Draft> | null | undefined): Draft =>
  Object.fromEntries(PROJECT_FEATURES.map(feature => [feature.key, storedFeatureValue(saved, feature.key)])) as Draft;

const confirmTurnOff = (keys: ProjectFeatureKey[]): boolean => {
  const names = keys.map(key => getProjectFeature(key).label).join(', ');
  return window.confirm(`Turn off ${names} for this project?\n\nIt will be hidden and blocked for everyone in this project. Its existing data is kept, and turning it back on restores access.`);
};

interface Props {
  /** Edit mode: the project to load and save. Leave out in Create Project. */
  projectId?: string;
  /** Only Super Admins may change features; others see them read-only. */
  canEdit: boolean;
  /** Create mode: reports the chosen values, saved with the new project. */
  onDraftChange?: (draft: Draft) => void;
}

export const ProjectFeaturesEditor: React.FC<Props> = ({ projectId, canEdit, onDraftChange }) => {
  const isCreate = !projectId;
  const [saved, setSaved] = useState<Draft>(defaultsDraft);
  const [draft, setDraft] = useState<Draft>(defaultsDraft);
  const [loading, setLoading] = useState(!isCreate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const state = await loadProjectFeatures(projectId);
      const values = toDraft(state.saved);
      setSaved(values);
      setDraft(values);
    } catch (loadError: any) {
      setError(loadError?.message || 'Could not load project features.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (isCreate) onDraftChange?.(draft); }, [draft, isCreate, onDraftChange]);

  const dirty = useMemo(() => PROJECT_FEATURES.some(feature => draft[feature.key] !== saved[feature.key]), [draft, saved]);
  const editable = canEdit && !loading && !saving;

  const setFeature = (key: ProjectFeatureKey, on: boolean) => {
    setSuccess('');
    if (on) {
      setDraft(prev => ({ ...prev, [key]: true }));
      return;
    }
    const dependents = dependentFeatures(draft, key);
    if (!confirmTurnOff([key, ...dependents])) return;
    setDraft(prev => {
      const next = { ...prev, [key]: false };
      dependents.forEach(dependent => { next[dependent] = false; });
      return next;
    });
  };

  const setGroup = (group: string, on: boolean) => {
    setSuccess('');
    const keys = PROJECT_FEATURES.filter(feature => feature.group === group).map(feature => feature.key);
    if (on) {
      setDraft(prev => {
        const next = { ...prev };
        // Twice, so a feature whose dependency is in the same group is switched on too.
        for (let pass = 0; pass < 2; pass++) {
          keys.forEach(key => { if (missingDependencies(next, key).length === 0) next[key] = true; });
        }
        return next;
      });
      return;
    }
    const after: Draft = { ...draft };
    keys.forEach(key => { after[key] = false; });
    const alsoOff = PROJECT_FEATURES.filter(feature => !keys.includes(feature.key) && after[feature.key] && missingDependencies(after, feature.key).length > 0).map(feature => feature.key);
    const turningOff = [...keys.filter(key => draft[key]), ...alsoOff];
    if (turningOff.length === 0 || !confirmTurnOff(turningOff)) return;
    alsoOff.forEach(key => { after[key] = false; });
    setDraft(after);
  };

  const save = async () => {
    if (!projectId || !dirty) return;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const state = await saveProjectFeatures(projectId, draft);
      const values = toDraft(state.saved);
      setSaved(values);
      setDraft(values);
      setSuccess('Features saved.');
    } catch (saveError: any) {
      setError(saveError?.message || 'Could not save project features.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-2">
            Features {!canEdit && <Lock size={10} className="text-slate-400" />}
          </p>
          <p className="text-[10px] text-slate-400 font-medium mt-0.5">
            {canEdit ? 'Choose which features this project can use.' : 'Only Super Admins can change features.'}
          </p>
        </div>
        {!isCreate && canEdit && (
          <button
            type="button"
            onClick={save}
            disabled={!dirty || saving || loading}
            className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-indigo-700 disabled:opacity-40 flex items-center gap-1.5"
          >
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save features
          </button>
        )}
      </div>

      {loading && (
        <div className="flex items-center gap-2 text-xs text-slate-500 py-6 justify-center">
          <Loader2 size={14} className="animate-spin" /> Loading features…
        </div>
      )}
      {error && (
        <div className="mb-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
          {!isCreate && <button type="button" onClick={load} className="ml-auto font-bold underline">Retry</button>}
        </div>
      )}
      {success && !dirty && (
        <div className="mb-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          <CheckCircle2 size={14} /> {success}
        </div>
      )}
      {dirty && !isCreate && canEdit && (
        <p className="mb-3 text-[10px] font-bold text-amber-600 uppercase tracking-widest">Unsaved changes: click Save features.</p>
      )}

      {!loading && (
        <div className="space-y-3">
          {PROJECT_FEATURE_GROUPS.map(group => {
            const features = PROJECT_FEATURES.filter(feature => feature.group === group);
            const allOn = features.every(feature => draft[feature.key]);
            return (
              <div key={group} className="rounded-xl bg-white border border-slate-100 p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] font-black text-slate-600 uppercase tracking-widest">{group}</span>
                  {canEdit && (
                    <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-500 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-indigo-600"
                        checked={allOn}
                        disabled={!editable}
                        onChange={event => setGroup(group, event.target.checked)}
                      />
                      Select all
                    </label>
                  )}
                </div>
                <div className="space-y-2">
                  {features.map(feature => {
                    const missing = missingDependencies(draft, feature.key);
                    const blocked = missing.length > 0 && !draft[feature.key];
                    return (
                      <label key={feature.key} className={`flex items-start gap-2.5 ${editable && !blocked ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}>
                        <input
                          type="checkbox"
                          className="mt-0.5 accent-indigo-600"
                          checked={draft[feature.key]}
                          disabled={!editable || blocked}
                          onChange={event => setFeature(feature.key, event.target.checked)}
                          aria-describedby={`feature-${feature.key}-desc`}
                        />
                        <span>
                          <span className="block text-xs font-bold text-slate-700">{feature.label}</span>
                          <span id={`feature-${feature.key}-desc`} className="block text-[10px] text-slate-400">{feature.description}</span>
                          {blocked && <span className="block text-[10px] font-bold text-amber-600">{describeDependency(feature.key)} Turn that on first.</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default ProjectFeaturesEditor;
