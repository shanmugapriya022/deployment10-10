// Minimal document store used by the payment service: Firestore in the app,
// an in-memory copy in tests. Transactions read first, then write; a create
// of an existing document fails the whole transaction.

export interface StoredDoc { id: string; data: any }
export type Filter = [field: string, value: unknown];

export interface PaymentTx {
  get: (collection: string, id: string) => Promise<any | null>;
  query: (collection: string, filters: Filter[]) => Promise<StoredDoc[]>;
  set: (collection: string, id: string, data: any, merge?: boolean) => void;
  create: (collection: string, id: string, data: any) => void;
}

export interface PaymentStore {
  get: (collection: string, id: string) => Promise<any | null>;
  query: (collection: string, filters: Filter[], limit?: number) => Promise<StoredDoc[]>;
  set: (collection: string, id: string, data: any, merge?: boolean) => Promise<void>;
  /** false when the document already exists. */
  create: (collection: string, id: string, data: any) => Promise<boolean>;
  runTransaction: <T>(fn: (tx: PaymentTx) => Promise<T>) => Promise<T>;
  newId: () => string;
}

const randomId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const matches = (data: any, filters: Filter[]) => filters.every(([field, value]) =>
  Array.isArray(value) && field.endsWith(' in') ? value.includes(data?.[field.slice(0, -3)]) : data?.[field] === value);

/** In-memory store with serialized transactions, for tests. */
export const createMemoryPaymentStore = () => {
  const collections = new Map<string, Map<string, any>>();
  const col = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };
  let queue: Promise<unknown> = Promise.resolve();

  const store: PaymentStore & { dump: (name: string) => StoredDoc[] } = {
    get: async (c, id) => clone(col(c).get(id) ?? null),
    query: async (c, filters, limit) => {
      const out = [...col(c).entries()].filter(([, data]) => matches(data, filters)).map(([id, data]) => ({ id, data: clone(data) }));
      return limit ? out.slice(0, limit) : out;
    },
    set: async (c, id, data, merge) => { col(c).set(id, merge ? { ...(col(c).get(id) || {}), ...clone(data) } : clone(data)); },
    create: async (c, id, data) => {
      if (col(c).has(id)) return false;
      col(c).set(id, clone(data));
      return true;
    },
    runTransaction: <T>(fn: (tx: PaymentTx) => Promise<T>): Promise<T> => {
      const run = async () => {
        const writes: (() => void)[] = [];
        const creates: [string, string][] = [];
        const tx: PaymentTx = {
          get: store.get,
          query: (c, filters) => store.query(c, filters),
          set: (c, id, data, merge) => writes.push(() => { col(c).set(id, merge ? { ...(col(c).get(id) || {}), ...clone(data) } : clone(data)); }),
          create: (c, id, data) => { creates.push([c, id]); writes.push(() => { col(c).set(id, clone(data)); }); }
        };
        const result = await fn(tx);
        for (const [c, id] of creates) if (col(c).has(id)) throw new Error(`ALREADY_EXISTS: ${c}/${id}`);
        writes.forEach(write => write());
        return result;
      };
      const next = queue.then(run, run);
      queue = next.catch(() => {});
      return next;
    },
    newId: randomId,
    dump: (name: string) => [...col(name).entries()].map(([id, data]) => ({ id, data: clone(data) }))
  };
  return store;
};

/** Firestore (firebase-admin) adapter. */
export const createFirestorePaymentStore = (adminDb: any): PaymentStore => {
  const buildQuery = (c: string, filters: Filter[]) => filters.reduce(
    (q: any, [field, value]) => field.endsWith(' in') ? q.where(field.slice(0, -3), 'in', value) : q.where(field, '==', value),
    adminDb.collection(c)
  );
  return {
    get: async (c, id) => {
      const snap = await adminDb.collection(c).doc(id).get();
      return snap.exists ? snap.data() : null;
    },
    query: async (c, filters, limit) => {
      let q = buildQuery(c, filters);
      if (limit) q = q.limit(limit);
      const snap = await q.get();
      return snap.docs.map((d: any) => ({ id: d.id, data: d.data() }));
    },
    set: async (c, id, data, merge) => { await adminDb.collection(c).doc(id).set(data, merge ? { merge: true } : {}); },
    create: async (c, id, data) => {
      try {
        await adminDb.collection(c).doc(id).create(data);
        return true;
      } catch (error: any) {
        if (error?.code === 6 || /already exists/i.test(String(error?.message))) return false;
        throw error;
      }
    },
    runTransaction: (fn) => adminDb.runTransaction((t: any) => fn({
      get: async (c, id) => {
        const snap = await t.get(adminDb.collection(c).doc(id));
        return snap.exists ? snap.data() : null;
      },
      query: async (c, filters) => (await t.get(buildQuery(c, filters))).docs.map((d: any) => ({ id: d.id, data: d.data() })),
      set: (c, id, data, merge) => { t.set(adminDb.collection(c).doc(id), data, merge ? { merge: true } : {}); },
      create: (c, id, data) => { t.create(adminDb.collection(c).doc(id), data); }
    })),
    newId: () => adminDb.collection('_ids').doc().id
  };
};
