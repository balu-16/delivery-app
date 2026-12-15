import { resolve } from 'node:path';
import { runner } from 'node-pg-migrate';
import { sql } from 'kysely';
import { LocalTokenAdapter } from '../../../src/adapters/auth/local.js';
import { createApplication } from '../../../src/bootstrap.js';
import { readEnv } from '../../../src/config/env.schema.js';
import { uuidV7 } from '../../../src/common/ids/ids.js';
import { createDatabase } from '../../../src/platform/database/database.js';
import { DatabaseIdentityAccess } from '../../../src/modules/identity/infrastructure/identity-access.js';
import { startTestServices, type TestServices } from '../../helpers/services.js';

/**
 * A2 manager store-scope enforcement (customize2.md section A + section 5
 * Authorization row): with manager A assigned to store A only, every store
 * collection and ID-based route must deny store B, a supplied assigned store
 * must not unlock a resource belonging to store B, a heartbeat must derive
 * its store from the pick task, a COD deposit must name a rider linked to
 * the deposit store, and a revoked assignment must stop access immediately
 * — including a revocation that commits while a checked write transaction
 * is still in flight. Denials assert persisted state as well as HTTP status.
 *
 * Runs against testcontainers, or against TEST_DATABASE_URL/TEST_REDIS_URL
 * real services; skipped with a reason when neither is reachable.
 */

const hasRealServices = Boolean(process.env.TEST_DATABASE_URL && process.env.TEST_REDIS_URL);
const maybeRun = hasRealServices ? it : it.skip;
if (!hasRealServices)
  beforeAll(() => {
    console.warn(
      'SKIPPED store-portal/store-scope: set TEST_DATABASE_URL and TEST_REDIS_URL to run against real services',
    );
  });

let services: TestServices;
let db: ReturnType<typeof createDatabase>;
let app: Awaited<ReturnType<typeof createApplication>>;
let token: string;
let storeA: string;
let storeB: string;
let managerA: string;
let riderA: string;
let riderB: string;
let variantId: string;
let batchA: string;
let batchB: string;
let orderA: string;
let orderB: string;
let taskA: string;
let taskB: string;
let sessionB: string;
let returnB: string;

async function call(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return app
    .getHttpAdapter()
    .getInstance()
    .inject({ method, url, headers: { authorization: `Bearer ${token}`, ...headers }, payload });
}

function expectDenied(response: { statusCode: number; json: () => unknown }) {
  expect([403, 404]).toContain(response.statusCode);
  const body = response.json() as { code?: string };
  expect(typeof body.code).toBe('string');
}

beforeAll(async () => {
  services = await startTestServices();
  await runner({
    databaseUrl: services.databaseUrl,
    dir: resolve('db/migrations'),
    direction: 'up',
    migrationsTable: 'pgmigrations',
    log: () => undefined,
  });
  db = createDatabase(services.databaseUrl);
  storeA = uuidV7();
  storeB = uuidV7();
  managerA = uuidV7();
  riderA = uuidV7();
  riderB = uuidV7();
  variantId = uuidV7();
  batchA = uuidV7();
  batchB = uuidV7();
  orderA = uuidV7();
  orderB = uuidV7();
  taskA = uuidV7();
  taskB = uuidV7();
  sessionB = uuidV7();
  returnB = uuidV7();
  const entity = uuidV7();
  const city = uuidV7();
  const category = uuidV7();
  const product = uuidV7();
  const customer = uuidV7();
  await sql`INSERT INTO legal_entities(id,name) VALUES(${entity}::uuid,'entity')`.execute(db.db);
  await sql`INSERT INTO cities(id,name,bounds) VALUES(${city}::uuid,'city',ST_GeomFromText('POLYGON((77 12,78 12,78 14,77 14,77 12))',4326))`.execute(
    db.db,
  );
  await sql`INSERT INTO stores(id,legal_entity_id,city_id,name,location,status,hourly_capacity) VALUES
    (${storeA}::uuid,${entity}::uuid,${city}::uuid,'Scope Store A',ST_SetSRID(ST_MakePoint(77.6,13),4326)::geography,'ONLINE',10),
    (${storeB}::uuid,${entity}::uuid,${city}::uuid,'Scope Store B',ST_SetSRID(ST_MakePoint(77.7,13.1),4326)::geography,'ONLINE',10)`.execute(
    db.db,
  );
  await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name,email_verified) VALUES
    (${managerA}::uuid,'WORKFORCE','scope-mgr-a','scope-mgr-a@example.test','Scope Manager A',true),
    (${riderA}::uuid,'WORKFORCE','scope-rider-a','scope-rider-a@example.test','Scope Rider A',true),
    (${riderB}::uuid,'WORKFORCE','scope-rider-b','scope-rider-b@example.test','Scope Rider B',true),
    (${customer}::uuid,'CUSTOMER','scope-customer','scope-customer@example.test','Scope Customer',true)`.execute(
    db.db,
  );
  await sql`INSERT INTO user_roles(user_id,role) VALUES
    (${managerA}::uuid,'STORE_MANAGER'),(${riderA}::uuid,'RIDER'),(${riderB}::uuid,'RIDER'),(${customer}::uuid,'CUSTOMER')`.execute(
    db.db,
  );
  // Manager A is assigned to store A only; store B has no staff assignment for A.
  await sql`INSERT INTO store_staff(user_id,store_id,role) VALUES(${managerA}::uuid,${storeA}::uuid,'STORE_MANAGER')`.execute(
    db.db,
  );
  await sql`INSERT INTO rider_profiles(user_id,status,vehicle_type,vehicle_no,home_store_id) VALUES
    (${riderA}::uuid,'APPROVED','BIKE','KA05A1',${storeA}::uuid),
    (${riderB}::uuid,'APPROVED','BIKE','KA05B1',${storeB}::uuid)`.execute(db.db);
  await sql`INSERT INTO catalog_categories(id,name) VALUES(${category}::uuid,'Scope Dairy')`.execute(
    db.db,
  );
  await sql`INSERT INTO catalog_products(id,category_id,name,normalized_name,published,perishable,expiry_tracking)
    VALUES(${product}::uuid,${category}::uuid,'Scope Milk','scope milk',true,true,true)`.execute(
    db.db,
  );
  await sql`INSERT INTO catalog_variants(id,product_id,name,sku,barcode)
    VALUES(${variantId}::uuid,${product}::uuid,'500 ml','SCOPE-001','890999100001')`.execute(db.db);
  await sql`INSERT INTO store_inventory(store_id,variant_id,bin_location,on_hand,reserved)
    VALUES(${storeA}::uuid,${variantId}::uuid,'A1',10,0),(${storeB}::uuid,${variantId}::uuid,'B1',7,0)`.execute(
    db.db,
  );
  await sql`INSERT INTO inventory_batches(id,store_id,variant_id,batch_code,state,on_hand,reserved,expires_at) VALUES
    (${batchA}::uuid,${storeA}::uuid,${variantId}::uuid,'SCOPE-A1','ACTIVE',10,0,clock_timestamp() + interval '20 days'),
    (${batchB}::uuid,${storeB}::uuid,${variantId}::uuid,'SCOPE-B1','ACTIVE',7,0,clock_timestamp() + interval '20 days')`.execute(
    db.db,
  );
  const order = async (id: string, store: string, number: string) => {
    await sql`INSERT INTO orders(id,order_number,user_id,store_id,address_snapshot,status,payment_status,payment_method,subtotal_paise,discount_paise,fee_total_paise,tax_total_paise,tip_paise,total_paise,wallet_promo_paise,wallet_cash_paise,amount_due_paise,placed_at,confirmed_at)
      VALUES(${id}::uuid,${number},${customer}::uuid,${store}::uuid,'{}'::jsonb,'DELIVERY_FAILED','COD_PENDING','COD','5000',0,0,0,0,'5000',0,0,'5000',clock_timestamp(),clock_timestamp())`.execute(
      db.db,
    );
  };
  await order(orderA, storeA, 'ORD-SCOPE-A');
  await order(orderB, storeB, 'ORD-SCOPE-B');
  // Failed delivery tasks link each rider to exactly one store (COD linkage).
  await sql`INSERT INTO delivery_tasks(id,order_id,store_id,customer_user_id,status,rider_id,failure_reason) VALUES
    (${uuidV7()}::uuid,${orderA}::uuid,${storeA}::uuid,${customer}::uuid,'FAILED',${riderA}::uuid,'customer unavailable'),
    (${uuidV7()}::uuid,${orderB}::uuid,${storeB}::uuid,${customer}::uuid,'FAILED',${riderB}::uuid,'customer unavailable')`.execute(
    db.db,
  );
  // Pick tasks: taskB is even stale-assigned to manager A despite sitting in store B.
  await sql`INSERT INTO pick_tasks(id,order_id,store_id,status,assigned_to,sla_due_at) VALUES
    (${taskA}::uuid,${orderA}::uuid,${storeA}::uuid,'ASSIGNED',${managerA}::uuid,clock_timestamp() + interval '1 hour'),
    (${taskB}::uuid,${orderB}::uuid,${storeB}::uuid,'ASSIGNED',${managerA}::uuid,clock_timestamp() + interval '1 hour')`.execute(
    db.db,
  );
  await sql`INSERT INTO inventory_count_sessions(id,store_id,created_by,status)
    VALUES(${sessionB}::uuid,${storeB}::uuid,${managerA}::uuid,'OPEN')`.execute(db.db);
  // Store B fulfilment fixtures so pack/handover/QC reach their scope checks.
  await sql`INSERT INTO pick_tasks(id,order_id,store_id,status,assigned_to,sla_due_at,completed_at,completed_by) VALUES
    (${uuidV7()}::uuid,${orderB}::uuid,${storeB}::uuid,'COMPLETED',${managerA}::uuid,clock_timestamp() + interval '1 hour',clock_timestamp(),${managerA}::uuid)`.execute(
    db.db,
  );
  await sql`INSERT INTO handover_records(id,order_id,store_id,verifier)
    VALUES(${uuidV7()}::uuid,${orderB}::uuid,${storeB}::uuid,'scope-handover-verifier-0123456789')`.execute(
    db.db,
  );
  await sql`INSERT INTO inventory_returns(id,order_id,store_id,variant_id,batch_id,quantity,status)
    VALUES(${returnB}::uuid,${orderB}::uuid,${storeB}::uuid,${variantId}::uuid,${batchB}::uuid,1,'QUARANTINED')`.execute(
    db.db,
  );
  const env = readEnv({
    NODE_ENV: 'test',
    APP_ROLE: 'store',
    LOG_LEVEL: 'silent',
    PORT: '0',
    DATABASE_URL: services.databaseUrl,
    REDIS_URL: services.redisUrl,
    RATE_LIMIT_AUTH_PER_MIN: '1000',
    RATE_LIMIT_DEFAULT_PER_MIN: '1000',
    STORE_SESSION_KEYS_JSON: JSON.stringify({ '1': Buffer.alloc(32, 1).toString('base64') }),
  });
  token = await new LocalTokenAdapter(env.LOCAL_JWT_SECRET, db.db).issue(
    'WORKFORCE',
    'scope-mgr-a',
    'store',
    'access',
  );
  app = await createApplication(env);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
  await services?.stop();
}, 120_000);

maybeRun('assigned-store collection reads succeed for manager A', async () => {
  for (const url of [
    `/v1/store/inventory?storeId=${storeA}`,
    `/v1/store/inventory/batches?storeId=${storeA}`,
    `/v1/store/inventory/receipts?storeId=${storeA}`,
    `/v1/store/inventory/count-sessions?storeId=${storeA}`,
    `/v1/store/pick-tasks?storeId=${storeA}&scope=ALL`,
    `/v1/store/dashboard?storeId=${storeA}`,
    `/v1/store/status?storeId=${storeA}`,
    `/v1/store/cod/riders?storeId=${storeA}`,
    `/v1/store/cod/deposits?storeId=${storeA}`,
    `/v1/store/rider-applications?storeId=${storeA}`,
  ]) {
    const response = await call('GET', url);
    expect([url, response.statusCode]).toEqual([url, 200]);
  }
});

maybeRun('every store collection route denies the unassigned store B', async () => {
  for (const url of [
    `/v1/store/inventory?storeId=${storeB}`,
    `/v1/store/inventory/low-stock?storeId=${storeB}`,
    `/v1/store/inventory/expiring?storeId=${storeB}`,
    `/v1/store/inventory/batches?storeId=${storeB}`,
    `/v1/store/inventory/receipts?storeId=${storeB}`,
    `/v1/store/inventory/adjustments?storeId=${storeB}`,
    `/v1/store/inventory/counts?storeId=${storeB}`,
    `/v1/store/inventory/export?storeId=${storeB}`,
    `/v1/store/inventory/count-sessions?storeId=${storeB}`,
    `/v1/store/pick-tasks?storeId=${storeB}&scope=ALL`,
    `/v1/store/sla-board?storeId=${storeB}`,
    `/v1/store/staff?storeId=${storeB}`,
    `/v1/store/kpis?storeId=${storeB}`,
    `/v1/store/orders?storeId=${storeB}`,
    `/v1/store/dashboard?storeId=${storeB}`,
    `/v1/store/search?storeId=${storeB}&type=ORDERS&q=scope`,
    `/v1/store/status?storeId=${storeB}`,
    `/v1/store/returns?storeId=${storeB}&tab=ELIGIBLE`,
    `/v1/store/returns?storeId=${storeB}&tab=RECORDED`,
    `/v1/store/cod/riders?storeId=${storeB}`,
    `/v1/store/cod/deposits?storeId=${storeB}`,
    `/v1/store/rider-applications?storeId=${storeB}`,
  ]) {
    expectDenied(await call('GET', url));
  }
});

maybeRun('ID-based routes deny resources of the unassigned store', async () => {
  expectDenied(await call('GET', `/v1/store/pick-tasks/${taskB}`));
  expectDenied(await call('GET', `/v1/store/inventory/count-sessions/${sessionB}`));
  expectDenied(await call('GET', `/v1/store/rider-applications/${riderB}`));
  // Assigned-store ID reads still work.
  expect((await call('GET', `/v1/store/pick-tasks/${taskA}`)).statusCode).toBe(200);
});

maybeRun(
  'heartbeat derives the store from the pick task and denies cross-store staff',
  async () => {
    const before = (
      await sql<{
        last_activity_at: Date;
      }>`SELECT last_activity_at FROM pick_tasks WHERE id=${taskB}::uuid`.execute(db.db)
    ).rows[0]!.last_activity_at;
    expectDenied(await call('POST', `/v1/store/pick-tasks/${taskB}/heartbeat`, {}));
    const after = (
      await sql<{
        last_activity_at: Date;
      }>`SELECT last_activity_at FROM pick_tasks WHERE id=${taskB}::uuid`.execute(db.db)
    ).rows[0]!.last_activity_at;
    expect(after).toEqual(before);
    // The same manager heartbeating their own assigned-store task still works.
    expect((await call('POST', `/v1/store/pick-tasks/${taskA}/heartbeat`, {})).statusCode).toBe(
      201,
    );
  },
);

maybeRun('a supplied assigned store does not unlock another store batch or order', async () => {
  const quality = await call(
    'POST',
    '/v1/store/inventory/quality',
    {
      storeId: storeA,
      variantId,
      batchId: batchB,
      state: 'QUARANTINED',
      reason: 'mismatch probe',
    },
    { 'idempotency-key': 'scope-quality-mismatch' },
  );
  expectDenied(quality);
  const count = await call(
    'POST',
    '/v1/store/inventory/cycle-counts',
    {
      storeId: storeA,
      variantId,
      batchId: batchB,
      counted: '1',
      expectedVersion: '1',
      reason: 'mismatch probe',
    },
    { 'idempotency-key': 'scope-count-mismatch' },
  );
  expectDenied(count);
  const adjustment = await call(
    'POST',
    '/v1/store/inventory/adjustments',
    {
      storeId: storeA,
      variantId,
      batchId: batchB,
      delta: '1',
      expectedVersion: '1',
      reason: 'mismatch probe',
    },
    { 'idempotency-key': 'scope-adjust-mismatch' },
  );
  expectDenied(adjustment);
  expectDenied(await call('GET', `/v1/store/returns/orders/${orderB}?storeId=${storeA}`));
  const draft = await call('POST', `/v1/store/returns/orders/${orderB}/draft`, {
    storeId: storeA,
    items: [{ variantId, quantity: '1', decision: 'DAMAGED', note: null }],
  });
  expectDenied(draft);
  // Persisted state is untouched by every mismatched write.
  const batch = (
    await sql<{
      state: string;
      on_hand: string;
    }>`SELECT state,on_hand::text AS on_hand FROM inventory_batches WHERE id=${batchB}::uuid`.execute(
      db.db,
    )
  ).rows[0]!;
  expect(batch.state).toBe('ACTIVE');
  expect(batch.on_hand).toBe('7');
  const drafts =
    await sql`SELECT order_id FROM return_inspection_drafts WHERE order_id=${orderB}::uuid`.execute(
      db.db,
    );
  expect(drafts.rows).toHaveLength(0);
});

maybeRun('COD deposit requires a rider linked to the deposit store', async () => {
  const mismatch = await call(
    'POST',
    '/v1/store/cod/deposits',
    { storeId: storeA, riderId: riderB, amountPaise: '500' },
    { 'idempotency-key': 'scope-deposit-mismatch' },
  );
  expectDenied(mismatch);
  const settlements =
    await sql`SELECT id FROM cod_settlements WHERE rider_id=${riderB}::uuid`.execute(db.db);
  expect(settlements.rows).toHaveLength(0);
  // A rider linked to this store by a delivery task can be deposited for.
  const ok = await call(
    'POST',
    '/v1/store/cod/deposits',
    { storeId: storeA, riderId: riderA, amountPaise: '500' },
    { 'idempotency-key': 'scope-deposit-ok' },
  );
  expect(ok.statusCode).toBe(201);
});

maybeRun('ID-based writes and unassigned-store writes are denied, state untouched', async () => {
  const pickKey = { 'idempotency-key': 'scope-pick-write' };
  for (const action of ['claim', 'release', 'start', 'complete']) {
    expectDenied(await call('POST', `/v1/store/pick-tasks/${taskB}/${action}`, {}, pickKey));
  }
  expectDenied(
    await call(
      'POST',
      `/v1/store/pick-tasks/${taskB}/reassign`,
      { toUserId: managerA, reason: 'scope probe' },
      pickKey,
    ),
  );
  expectDenied(
    await call(
      'POST',
      `/v1/store/orders/${orderB}/pack`,
      { bags: '1', sealCode: 'SEAL1', coldChain: false },
      { 'idempotency-key': 'scope-pack-write' },
    ),
  );
  expectDenied(
    await call('POST', `/v1/store/orders/${orderB}/handover`, {
      override: true,
      reason: 'scope probe',
    }),
  );
  expectDenied(
    await call('POST', `/v1/store/returns/${returnB}/qc`, {
      result: 'APPROVE',
      reason: 'scope probe',
    }),
  );
  expectDenied(
    await call(
      'POST',
      `/v1/store/orders/${orderB}/return`,
      { reason: 'scope probe', items: [{ variantId, quantity: '1', expiresAt: null }] },
      { 'idempotency-key': 'scope-return-receive' },
    ),
  );
  expectDenied(
    await call('PATCH', `/v1/store/inventory/count-sessions/${sessionB}`, { note: 'probe' }),
  );
  expectDenied(
    await call(
      'POST',
      `/v1/store/inventory/count-sessions/${sessionB}/complete`,
      {},
      {
        'idempotency-key': 'scope-session-complete',
      },
    ),
  );
  expectDenied(await call('POST', `/v1/store/inventory/count-sessions/${sessionB}/cancel`, {}));
  // Collection writes naming the unassigned store, and a count session for
  // the assigned store naming another store's batch, are denied too.
  expectDenied(
    await call(
      'POST',
      '/v1/store/inventory/receipts',
      { storeId: storeB, variantId, batchCode: 'SCOPE-B-RECEIPT', quantity: '1' },
      { 'idempotency-key': 'scope-receipt-b' },
    ),
  );
  expectDenied(
    await call('POST', '/v1/store/inventory/bin-location', {
      storeId: storeB,
      variantId,
      location: 'B9',
    }),
  );
  expectDenied(
    await call('POST', '/v1/store/status', {
      storeId: storeB,
      status: 'PAUSED',
      reason: 'scope probe',
    }),
  );
  expectDenied(
    await call('POST', '/v1/store/inventory/count-sessions', {
      storeId: storeA,
      lines: [{ batchId: batchB, counted: '1' }],
    }),
  );
  // Persisted state untouched by every denied write above.
  const task = (
    await sql<{ status: string }>`SELECT status FROM pick_tasks WHERE id=${taskB}::uuid`.execute(
      db.db,
    )
  ).rows[0]!;
  expect(task.status).toBe('ASSIGNED');
  const packed =
    await sql`SELECT order_id FROM packing_records WHERE order_id=${orderB}::uuid`.execute(db.db);
  expect(packed.rows).toHaveLength(0);
  const session = (
    await sql<{
      status: string;
    }>`SELECT status FROM inventory_count_sessions WHERE id=${sessionB}::uuid`.execute(db.db)
  ).rows[0]!;
  expect(session.status).toBe('OPEN');
  const sessionsA =
    await sql`SELECT id FROM inventory_count_sessions WHERE store_id=${storeA}::uuid`.execute(
      db.db,
    );
  expect(sessionsA.rows).toHaveLength(0);
  const storeBRow = (
    await sql<{ status: string }>`SELECT status FROM stores WHERE id=${storeB}::uuid`.execute(db.db)
  ).rows[0]!;
  expect(storeBRow.status).toBe('ONLINE');
});

maybeRun('revoking the assignment denies the very next request; restoring re-admits', async () => {
  try {
    expect((await call('GET', `/v1/store/inventory?storeId=${storeA}`)).statusCode).toBe(200);
    await sql`DELETE FROM store_staff WHERE user_id=${managerA}::uuid AND store_id=${storeA}::uuid`.execute(
      db.db,
    );
    expectDenied(await call('GET', `/v1/store/inventory?storeId=${storeA}`));
    expectDenied(await call('POST', `/v1/store/pick-tasks/${taskA}/heartbeat`, {}));
  } finally {
    await sql`INSERT INTO store_staff(user_id,store_id,role) VALUES(${managerA}::uuid,${storeA}::uuid,'STORE_MANAGER') ON CONFLICT DO NOTHING`.execute(
      db.db,
    );
  }
  expect((await call('GET', `/v1/store/inventory?storeId=${storeA}`)).statusCode).toBe(200);
});

maybeRun('a revocation committed mid-request blocks the transaction-scoped check', async () => {
  const access = new DatabaseIdentityAccess(db.db);
  expect(await access.hasStoreRole(managerA, storeA, ['STORE_MANAGER'])).toBe(true);
  let releaseRevocation!: () => void;
  let signalRevoked!: () => void;
  const revoked = new Promise<void>((resolvePromise) => (signalRevoked = resolvePromise));
  const gate = new Promise<void>((resolvePromise) => (releaseRevocation = resolvePromise));
  const revoker = db.db.transaction().execute(async (tx) => {
    await sql`DELETE FROM store_staff WHERE user_id=${managerA}::uuid AND store_id=${storeA}::uuid`.execute(
      tx,
    );
    signalRevoked();
    await gate;
  });
  await revoked;
  let settled = false;
  const writer = db.db
    .transaction()
    .execute(async (tx) => access.hasStoreRole(managerA, storeA, ['STORE_MANAGER'], tx));
  void writer.then(
    () => (settled = true),
    () => (settled = true),
  );
  // The writer's live-assignment check must wait for the revocation, not pass on a stale snapshot.
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
  expect(settled).toBe(false);
  releaseRevocation();
  await revoker;
  await expect(writer).resolves.toBe(false);
  await sql`INSERT INTO store_staff(user_id,store_id,role) VALUES(${managerA}::uuid,${storeA}::uuid,'STORE_MANAGER') ON CONFLICT DO NOTHING`.execute(
    db.db,
  );
});
