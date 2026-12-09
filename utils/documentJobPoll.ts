/**
 * Polls a server document job (AI Test Cases / BRD analysis) until it ends.
 *
 * The previous loop ignored every failed status call and only gave up after
 * 15 minutes, so a job lost by the server (restart, other instance) or one that
 * stopped making progress left the page loading with nothing generated.
 * This poller:
 *  - never overlaps requests,
 *  - fails after `lostAfterMs` of "job not found" answers,
 *  - asks the server to resume once when the job makes no progress for
 *    `stallAfterMs`, and fails with a clear message if it stalls again,
 *  - still stops after `maxWaitMs`.
 */

export interface DocumentJobStatus {
  status?: string;
  stage?: string;
  completedChunks?: number;
  totalChunks?: number;
  updatedAt?: string;
  error?: string;
  scenarios?: any[];
  creditResult?: any;
  [key: string]: any;
}

export interface DocumentJobPollOptions {
  jobId: string;
  /** Returns the HTTP status and parsed body of GET job-status. */
  fetchStatus: (jobId: string) => Promise<{ httpStatus: number; data: any }>;
  /** Asks the server to continue a stalled job; resolves true when accepted. */
  resume?: (jobId: string) => Promise<boolean>;
  onStage?: (stage: string) => void;
  intervalMs?: number;
  stallAfterMs?: number;
  lostAfterMs?: number;
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const JOB_LOST_MESSAGE = 'The document analysis job was lost on the server (it may have restarted). Please click Generate again.';
export const JOB_STALLED_MESSAGE = 'The document analysis stopped making progress on the server. Please click Generate again; if it keeps happening, try a smaller document or fewer instructions.';
export const JOB_TIMEOUT_MESSAGE = 'Document analysis took longer than 15 minutes and was stopped. Please try a smaller document.';

const progressKey = (data: DocumentJobStatus): string =>
  [data.status, data.stage, data.completedChunks, data.updatedAt].map(value => String(value ?? '')).join('|');

export const pollDocumentJob = async (options: DocumentJobPollOptions): Promise<DocumentJobStatus> => {
  const now = options.now || (() => Date.now());
  const sleep = options.sleep || ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const intervalMs = options.intervalMs ?? 2000;
  const stallAfterMs = options.stallAfterMs ?? 5 * 60 * 1000;
  const lostAfterMs = options.lostAfterMs ?? 30 * 1000;
  const maxWaitMs = options.maxWaitMs ?? 15 * 60 * 1000;

  const startedAt = now();
  let lastProgressKey = '';
  let lastProgressAt = startedAt;
  let notFoundSince: number | null = null;
  let resumed = false;

  while (true) {
    if (now() - startedAt > maxWaitMs) throw new Error(JOB_TIMEOUT_MESSAGE);

    let result: { httpStatus: number; data: any } | null = null;
    try {
      result = await options.fetchStatus(options.jobId);
    } catch {
      result = null; // network blip: keep polling, the stall timer still runs
    }

    if (result?.httpStatus === 404) {
      notFoundSince = notFoundSince ?? now();
      if (now() - notFoundSince >= lostAfterMs) throw new Error(JOB_LOST_MESSAGE);
    } else {
      notFoundSince = null;
    }

    const data: DocumentJobStatus | undefined = result && result.httpStatus < 400 && result.data?.success !== false
      ? result.data
      : undefined;

    if (data) {
      if (data.stage) options.onStage?.(data.stage);
      const status = String(data.status || '').toUpperCase();
      if (status === 'COMPLETED') return data;
      if (status === 'FAILED') throw new Error(data.error || 'Document test case generation failed');

      const key = progressKey(data);
      if (key !== lastProgressKey) {
        lastProgressKey = key;
        lastProgressAt = now();
      }
    }

    if (now() - lastProgressAt >= stallAfterMs) {
      if (resumed || !options.resume) throw new Error(JOB_STALLED_MESSAGE);
      resumed = true;
      options.onStage?.('The analysis paused on the server; resuming unfinished sections...');
      let accepted = false;
      try {
        accepted = await options.resume(options.jobId);
      } catch {
        accepted = false;
      }
      if (!accepted) throw new Error(JOB_STALLED_MESSAGE);
      lastProgressAt = now();
    }

    await sleep(intervalMs);
  }
};
