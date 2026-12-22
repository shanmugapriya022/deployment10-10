/**
 * Durable recorded-flow steps (Record & Play and Upload Video flows).
 *
 * The project document is size-limited; its emergency pruning keeps only
 * `{ id, action, target, value, description }` per step, which drops the
 * locators playback needs ("Locator not captured"). Full steps are therefore
 * stored in their own Firestore sub-collection and restored over stripped
 * copies. These helpers are pure so the rules are unit-tested.
 */

type AnyStep = Record<string, any>;
type AnyFlow = { id?: string; steps?: AnyStep[] } & Record<string, any>;

/** A step carries what playback needs to find its element. */
export const isRichStep = (step: AnyStep | null | undefined): boolean =>
  Boolean(step && (step.locator || step.structuredLocator || step.scopedLocator || step.url || step.elementName));

/** A step reduced by the emergency pruning (or saved without locator data). */
export const isStrippedStep = (step: AnyStep | null | undefined): boolean => Boolean(step) && !isRichStep(step);

/** Only flows that still have locator data are worth storing (never store a stripped copy). */
export const flowHasRichSteps = (flow: AnyFlow | null | undefined): boolean =>
  Array.isArray(flow?.steps) && flow!.steps!.length > 0 && flow!.steps!.some(isRichStep);

const isLargeImage = (value: unknown) =>
  typeof value === 'string' && (value.startsWith('data:') || value.length > 2000);

/** Steps as stored: everything playback uses, minus large inline images. */
export const stepsForPayload = (steps: AnyStep[]): AnyStep[] =>
  (steps || []).map(step => {
    const copy: AnyStep = { ...step };
    if (isLargeImage(copy.screenshot)) delete copy.screenshot;
    if (isLargeImage(copy.contextImage)) delete copy.contextImage;
    return copy;
  });

/**
 * One-time copy of flows recorded before full steps were stored. Looks through
 * every local copy of the project (live data, browser and server backups) and
 * returns, per flow ID, the first copy with locators, but only for flows the
 * shared store has no usable steps for. Stored steps are never replaced, and
 * deleted flows are skipped.
 */
export const flowsToBackfill = <T extends AnyFlow>(
  sources: Array<T[] | null | undefined>,
  stored: Map<string, AnyStep[]>,
  deletedIds: Iterable<string> = []
): T[] => {
  const deleted = new Set(Array.from(deletedIds, id => String(id).trim().toLowerCase()));
  const picked = new Map<string, T>();
  for (const flows of sources) {
    if (!Array.isArray(flows)) continue;
    for (const flow of flows) {
      if (!flow?.id) continue;
      const id = String(flow.id);
      if (picked.has(id) || deleted.has(id.toLowerCase()) || !flowHasRichSteps(flow)) continue;
      const existing = stored.get(id);
      if (Array.isArray(existing) && existing.some(isRichStep)) continue;
      picked.set(id, flow);
    }
  }
  return Array.from(picked.values());
};

/**
 * Next stored-steps map after a live update of the stored records. A flow
 * whose records are mid-rewrite (its manifest exists but the parts do not yet
 * match) keeps its previous steps instead of disappearing; a flow whose
 * manifest is gone (deleted) is dropped.
 */
export const mergeFlowPayloadUpdate = (
  previous: Map<string, AnyStep[]>,
  assembled: Map<string, AnyStep[]>,
  manifestIds: Iterable<string>
): Map<string, AnyStep[]> => {
  const next = new Map(assembled);
  for (const id of manifestIds) {
    const key = String(id);
    if (!next.has(key) && previous.has(key)) next.set(key, previous.get(key)!);
  }
  return next;
};

/**
 * Restores stored steps over stripped copies. A step is replaced only when the
 * current copy is stripped and the stored one is not; an empty step list is
 * replaced by the stored list. Rich (possibly newer) steps are never touched.
 * Returns the same flow object when nothing changed.
 */
export const restoreFlowSteps = <T extends AnyFlow>(flows: T[], payloads: Map<string, AnyStep[]>): T[] =>
  (flows || []).map(flow => {
    if (!flow?.id) return flow;
    const stored = payloads.get(String(flow.id));
    if (!stored || stored.length === 0) return flow;
    const current = Array.isArray(flow.steps) ? flow.steps : [];
    if (current.length === 0) return { ...flow, steps: stored };

    const storedById = new Map(stored.filter(step => step?.id).map(step => [String(step.id), step]));
    let changed = false;
    const steps = current.map((step, index) => {
      if (!isStrippedStep(step)) return step;
      const replacement = (step?.id && storedById.get(String(step.id))) || (!step?.id ? stored[index] : undefined);
      if (!replacement || !isRichStep(replacement)) return step;
      changed = true;
      // Keep a value the user may have edited on the stripped copy.
      return { ...replacement, ...(step.value !== undefined && step.value !== null && step.value !== '' ? { value: step.value } : {}) };
    });
    return changed ? { ...flow, steps } : flow;
  });
