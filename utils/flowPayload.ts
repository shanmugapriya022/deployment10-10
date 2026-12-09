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
