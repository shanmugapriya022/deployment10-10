import { defaultThinkingConfigFor, isThinkingConfigRejection, markLegacyThinkingModel } from './geminiThinking';
import type { ModelAttempt } from './geminiResilience';

/**
 * Runs a text/JSON request as a stream and returns it in the shape of a normal
 * response. Each received part reports progress, so a long answer is not
 * mistaken for a model that stopped responding.
 */
export const generateContentStreamed = async (models: any, request: any, attempt: ModelAttempt): Promise<any> => {
  const run = async (thinkingConfig: any) => {
    const stream = await models.generateContentStream({
      ...request,
      config: { ...(request.config || {}), thinkingConfig, abortSignal: attempt.signal }
    });
    let text = '';
    let finishReason: string | undefined;
    let usageMetadata: any;
    let promptFeedback: any;
    for await (const chunk of stream) {
      attempt.onProgress();
      const candidate = chunk?.candidates?.[0];
      for (const part of candidate?.content?.parts || []) {
        if (typeof part?.text === 'string' && !part.thought) text += part.text;
      }
      finishReason = candidate?.finishReason || finishReason;
      usageMetadata = chunk?.usageMetadata || usageMetadata;
      promptFeedback = chunk?.promptFeedback || promptFeedback;
    }
    // Without a finish reason the connection dropped and the answer is incomplete.
    if (!finishReason && !promptFeedback?.blockReason) throw new Error('Gemini network stream ended before the answer was complete');
    return { text, candidates: [{ content: { parts: [{ text }] }, finishReason }], usageMetadata, promptFeedback };
  };

  const requested = request.config?.thinkingConfig;
  const thinkingConfig = requested || defaultThinkingConfigFor(String(request.model || ''));
  try {
    return await run(thinkingConfig);
  } catch (error) {
    if (requested || !thinkingConfig.thinkingLevel || !isThinkingConfigRejection(error)) throw error;
    markLegacyThinkingModel(String(request.model || ''));
    return run({ thinkingBudget: 0 });
  }
};
