import React from 'react';
import { InstructionField, getTestCaseFieldValue } from '../utils/instructionAnalysis';

interface RequestedFieldsViewProps {
  testCase: any;
  /** Field keys rendered elsewhere (for example the title in a card header). */
  skipKeys?: string[];
  compact?: boolean;
}

/**
 * Renders a test case using only the fields the user requested in the
 * analyzed Refine Instructions, in the requested order.
 */
export const RequestedFieldsView: React.FC<RequestedFieldsViewProps> = ({ testCase, skipKeys = [], compact = false }) => {
  const fields: InstructionField[] = Array.isArray(testCase?.outputFields) ? testCase.outputFields : [];
  const visible = fields.filter(field => !skipKeys.includes(field.key));
  if (visible.length === 0) return null;

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-3'}>
      {visible.map(field => {
        const value = getTestCaseFieldValue(testCase, field);
        const isList = Array.isArray(value);
        const isEmpty = isList ? value.length === 0 : !String(value || '').trim();
        return (
          <div key={field.key}>
            <h5 className={`font-black uppercase tracking-wider text-slate-400 ${compact ? 'text-[9px] mb-0.5' : 'text-[10px] mb-1'}`}>
              {field.label}
            </h5>
            {isEmpty ? (
              <p className="text-[11px] text-slate-400 italic">Not provided</p>
            ) : isList ? (
              field.key === 'steps' ? (
                <ol className={`space-y-1 bg-slate-50 rounded-lg text-xs text-slate-700 font-medium ${compact ? 'p-1.5' : 'p-2.5'}`}>
                  {(value as string[]).map((item, index) => (
                    <li key={index} className="flex items-start gap-2">
                      <span className="font-mono text-slate-400 font-bold shrink-0">{index + 1}.</span>
                      <span className="whitespace-pre-wrap">{item.replace(/^\s*\d+[.)]\s*/, '')}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <ul className={`list-disc list-inside space-y-0.5 bg-slate-50 rounded-lg text-xs text-slate-700 ${compact ? 'p-1.5' : 'p-2.5'}`}>
                  {(value as string[]).map((item, index) => (
                    <li key={index} className="whitespace-pre-wrap">{item}</li>
                  ))}
                </ul>
              )
            ) : (
              <div className={`bg-slate-50 border border-slate-100 rounded-lg text-xs text-slate-800 font-medium leading-relaxed whitespace-pre-wrap ${compact ? 'p-1.5' : 'p-2.5'}`}>
                {value as string}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
