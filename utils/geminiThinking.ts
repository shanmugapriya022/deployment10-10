/**
 * Low-latency "thinking" configuration for Gemini calls.
 *
 * Gemini 3-series models control reasoning with `thinkingLevel`; the legacy
 * `thinkingBudget: 0` is not reliably honoured there and leaves them at their
 * slow default (dynamic/high) thinking, which made ordinary generations exceed
 * the per-call timeout. Older models keep `thinkingBudget: 0`.
 *
 * If a model rejects `thinkingLevel`, callers record it with
 * `markLegacyThinkingModel` and retry once with the legacy setting.
 */

const legacyThinkingModels = new Set<string>();

export const defaultThinkingConfigFor = (model: string): Record<string, any> =>
  /^gemini-3/i.test(String(model || '')) && !legacyThinkingModels.has(String(model || ''))
    ? { thinkingLevel: 'LOW' }
    : { thinkingBudget: 0 };

export const markLegacyThinkingModel = (model: string): void => {
  legacyThinkingModels.add(String(model || ''));
};

/** True when an API error says the thinking configuration itself is not accepted. */
export const isThinkingConfigRejection = (error: unknown): boolean => {
  const message = String((error as any)?.message || error || '');
  return /thinking/i.test(message) && /invalid|unsupported|not supported|400/i.test(message);
};
