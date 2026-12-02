/**
 * Shared resilience policy for Gemini calls.
 *
 * Transient failures (timeout, rate limit, 5xx/overloaded, network) are
 * retried on the fallback model instead of surfacing to the user:
 *   1. requested/primary model, normal timeout
 *   2. fallback model, normal timeout
 *   3. fallback model, extended timeout (after a short backoff)
 * Permanent failures (invalid request, authentication, safety blocks) are
 * thrown immediately: retrying them cannot succeed.
 */

export const GEMINI_TIMEOUT_CODE = 'GEMINI_MODEL_TIMEOUT';
/** Transient retries (all models) are exhausted; callers must not retry again. */
export const GEMINI_UNAVAILABLE_CODE = 'GEMINI_UNAVAILABLE';

export const FRIENDLY_TIMEOUT_MESSAGE =
  'The AI service is under heavy load and did not finish in time, even after retrying on the backup model. Please try again in a minute.';

export const FRIENDLY_BUSY_MESSAGE =
  'The AI service is temporarily busy. Your request was retried on the backup model but could not complete. Please try again in a minute.';

export interface ResilienceOptions {
  fallbackModel?: string;
  timeoutMs: number;
  /** Delay before the final attempt (ms). */
  backoffMs?: number;
  label?: string;
  sleep?: (ms: number) => Promise<void>;
}

export type FailureKind = 'timeout' | 'transient' | 'permanent';

export const classifyGeminiFailure = (error: any): FailureKind => {
  if (error?.code === GEMINI_TIMEOUT_CODE) return 'timeout';
  const status = Number(error?.status ?? error?.code ?? error?.response?.status);
  const message = String(error?.message || error || '');
  if (status === 400 || status === 401 || status === 403 ||
    /INVALID_ARGUMENT|PERMISSION_DENIED|API key not valid|API_KEY|leaked|SAFETY|blocked by safety/i.test(message)) {
    return 'permanent';
  }
  // 404 / NOT_FOUND usually means the model is unavailable: switch models.
  if (status === 404 || status === 408 || status === 429 || (status >= 500 && status < 600) ||
    /\b(404|429|500|502|503|504)\b|NOT_FOUND|RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|high demand|rate limit|quota|DEADLINE_EXCEEDED|INTERNAL|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|fetch failed|network/i.test(message)) {
    return 'transient';
  }
  return 'permanent';
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error: any = new Error(`Gemini model request exceeded ${Math.round(timeoutMs / 1000)} seconds`);
          error.code = GEMINI_TIMEOUT_CODE;
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Runs `call(model)` with the resilience policy. Returns the first success;
 * throws the permanent error, or a friendly error once transient retries are
 * exhausted (keeping `code` for timeouts).
 */
export async function runWithModelFallback<T>(
  call: (model: string) => Promise<T>,
  requestedModel: string,
  options: ResilienceOptions
): Promise<T> {
  const sleep = options.sleep || ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const fallback = options.fallbackModel && options.fallbackModel !== requestedModel ? options.fallbackModel : '';
  const plan: Array<{ model: string; timeoutMs: number; delayMs: number }> = [
    { model: requestedModel, timeoutMs: options.timeoutMs, delayMs: 0 },
    ...(fallback ? [{ model: fallback, timeoutMs: options.timeoutMs, delayMs: 0 }] : []),
    // Extended final attempt, capped so the total stays inside job polling windows.
    { model: fallback || requestedModel, timeoutMs: Math.max(options.timeoutMs, Math.min(options.timeoutMs * 2, 180000)), delayMs: options.backoffMs ?? 2000 },
  ];

  let lastError: any = null;
  let lastKind: FailureKind = 'transient';
  for (let index = 0; index < plan.length; index++) {
    const step = plan[index];
    if (step.delayMs) await sleep(step.delayMs);
    try {
      return await withTimeout(call(step.model), step.timeoutMs);
    } catch (error: any) {
      lastError = error;
      lastKind = classifyGeminiFailure(error);
      if (lastKind === 'permanent') {
        // A model-specific rejection on the first model may still succeed on
        // the other model (previous behaviour); authentication never will.
        const status = Number(error?.status ?? error?.code);
        const isAuth = status === 401 || status === 403 || /PERMISSION_DENIED|API key not valid|API_KEY|leaked/i.test(String(error?.message || error));
        if (index === 0 && fallback && !isAuth) {
          console.warn(`[Gemini${options.label ? ` ${options.label}` : ''}] ${step.model} rejected the request (${String(error?.message || error).slice(0, 120)}); trying ${fallback} once.`);
          try {
            return await withTimeout(call(fallback), options.timeoutMs);
          } catch (fallbackError: any) {
            if (classifyGeminiFailure(fallbackError) === 'permanent') throw fallbackError;
            lastError = fallbackError;
            lastKind = classifyGeminiFailure(fallbackError);
            // Transient on the fallback: continue with the final extended attempt.
            index = plan.length - 2;
            continue;
          }
        }
        throw error;
      }
      if (index < plan.length - 1) {
        console.warn(`[Gemini${options.label ? ` ${options.label}` : ''}] ${step.model} ${lastKind === 'timeout' ? `did not respond within ${Math.round(step.timeoutMs / 1000)}s` : `failed (${String(error?.message || error).slice(0, 120)})`}; retrying on ${plan[index + 1].model}.`);
      }
    }
  }

  const finalError: any = new Error(lastKind === 'timeout' ? FRIENDLY_TIMEOUT_MESSAGE : FRIENDLY_BUSY_MESSAGE);
  finalError.code = lastKind === 'timeout' ? GEMINI_TIMEOUT_CODE : GEMINI_UNAVAILABLE_CODE;
  finalError.cause = lastError;
  throw finalError;
}
