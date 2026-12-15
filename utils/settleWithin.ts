/**
 * Waits up to `ms` for `save`. Resolves 'saved' when it finishes in time,
 * 'pending' when it is still running (it keeps running), and rejects when it
 * fails in time. A project save updates the page state and its local and
 * server backups before the Firestore write, so a pending save is already kept.
 */
export function settleWithin(save: Promise<unknown>, ms: number): Promise<'saved' | 'pending'> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve('pending'), ms);
    save.then(
      () => { clearTimeout(timer); resolve('saved'); },
      error => { clearTimeout(timer); reject(error); }
    );
  });
}
