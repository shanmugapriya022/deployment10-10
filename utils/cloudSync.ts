/**
 * Waits up to `waitMs` for a cloud write. Returns 'done' when it finished in
 * time and 'pending' when it is still running (the write is not cancelled).
 * A write that fails within the wait rejects, so callers can report it.
 */
export const waitForCloudSync = async (
  write: Promise<unknown>,
  waitMs: number
): Promise<'done' | 'pending'> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      write.then(() => 'done' as const),
      new Promise<'pending'>(resolve => {
        timer = setTimeout(() => resolve('pending'), waitMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};
