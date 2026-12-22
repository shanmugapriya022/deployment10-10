// Purchased credit packs. Each paid order becomes one pack that expires a set
// number of days after purchase. Plan credits and packs are spent earliest
// expiry first, so credits about to expire are used before newer ones.

export interface CreditLot {
  id: string;
  projectId: string;
  orderId: string;
  credits: number;
  remaining: number;
  purchasedAt: number;
  expiresAt: number;
}

export const activeLots = (lots: CreditLot[], now: number): CreditLot[] =>
  lots.filter(lot => lot.remaining > 0 && lot.expiresAt > now).sort((a, b) => a.expiresAt - b.expiresAt || a.purchasedAt - b.purchasedAt);

export const lotBalance = (lots: CreditLot[], now: number): number =>
  activeLots(lots, now).reduce((sum, lot) => sum + lot.remaining, 0);

export interface PurchasedCreditsSummary {
  available: number;
  /** Expiry of the pack that expires first, or null when none is active. */
  nextExpiry: number | null;
  lots: { id: string; credits: number; remaining: number; purchasedAt: number; expiresAt: number }[];
}

export const summarizeLots = (lots: CreditLot[], now: number): PurchasedCreditsSummary => {
  const active = activeLots(lots, now);
  return {
    available: active.reduce((sum, lot) => sum + lot.remaining, 0),
    nextExpiry: active.length ? active[0].expiresAt : null,
    lots: active.map(({ id, credits, remaining, purchasedAt, expiresAt }) => ({ id, credits, remaining, purchasedAt, expiresAt }))
  };
};

export interface DeductionSplit {
  fromPlan: number;
  fromLots: { id: string; amount: number }[];
}

/**
 * Splits a charge between the plan's remaining credits and active packs,
 * earliest expiry first. Returns null when there are not enough credits.
 */
export const splitDeduction = (
  cost: number,
  planRemaining: number,
  planExpiresAt: number,
  lots: CreditLot[],
  now: number
): DeductionSplit | null => {
  if (cost <= 0) return { fromPlan: 0, fromLots: [] };
  const buckets: { id: string | null; available: number; expiresAt: number }[] = [
    ...(planRemaining > 0 ? [{ id: null, available: planRemaining, expiresAt: planExpiresAt || Number.MAX_SAFE_INTEGER }] : []),
    ...activeLots(lots, now).map(lot => ({ id: lot.id, available: lot.remaining, expiresAt: lot.expiresAt }))
  ].sort((a, b) => a.expiresAt - b.expiresAt);
  const total = buckets.reduce((sum, bucket) => sum + bucket.available, 0);
  if (total < cost) return null;
  let left = cost;
  const split: DeductionSplit = { fromPlan: 0, fromLots: [] };
  for (const bucket of buckets) {
    if (left <= 0) break;
    const take = Math.min(left, bucket.available);
    if (bucket.id === null) split.fromPlan += take;
    else split.fromLots.push({ id: bucket.id, amount: take });
    left -= take;
  }
  return split;
};

/** Plan credits a usage log used: its charge minus the part paid from packs. */
export const planCreditsOf = (log: { creditsConsumed?: number; purchasedCreditsUsed?: number }, fallback: number): number =>
  Math.max(0, (log.creditsConsumed ?? fallback) - (Number(log.purchasedCreditsUsed) || 0));
