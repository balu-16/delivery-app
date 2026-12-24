import { resolve } from 'node:path';
import { runner } from 'node-pg-migrate';
import { sql } from 'kysely';
import { createDatabase, type DatabaseHandle } from '../../../src/platform/database/database.js';
import type { AppConfig } from '../../../src/modules/app-config/contracts/config.js';
import { PostgresRatings } from '../../../src/modules/ratings/infrastructure/postgres-ratings.js';
import { startTestServices, type TestServices } from '../../helpers/services.js';
import { seedDispatchWorld, emitConfirmedOrder } from '../../helpers/dispatch-fixture.js';
import { uuidV7 } from '../../../src/common/ids/ids.js';
let services: TestServices;
let db: DatabaseHandle;
beforeAll(async () => {
  services = await startTestServices();
  await runner({
    databaseUrl: services.databaseUrl,
    dir: resolve('db/migrations'),
    migrationsTable: 'pgmigrations',
    direction: 'up',
    log: () => undefined,
  });
  db = createDatabase(services.databaseUrl, 4);
}, 120000);
afterAll(async () => {
  await db?.close();
  await services?.stop();
}, 120000);
it('checks ownership and delivery, prevents duplicates and deduplicates low-rating tickets', async () => {
  const w = await world(),
    order = await emitConfirmedOrder(db, w);
  const config = {
    get: async (key: string) =>
      ({
        ratingWindowHours: 168,
        ratingEditHours: 24,
        ratingAggregateMinimumCount: 1,
        lowRatingThreshold: 2,
        supportFirstResponseSlaHours: 4,
        supportResolutionSlaHours: 24,
      })[key],
  } as unknown as AppConfig;
  const ratings = new PostgresRatings(db.db, config);
  const input = {
    targetType: 'ORDER' as const,
    targetId: order.orderId,
    stars: 1,
    comment: '<script>',
  };
  await expect(ratings.create(w.customer, order.orderId, input)).rejects.toThrow(
    'RATING_NOT_ALLOWED',
  );
  await sql`UPDATE orders SET status='DELIVERED',delivered_at=clock_timestamp() WHERE id=${order.orderId}::uuid`.execute(
    db.db,
  );
  await expect(ratings.create(w.rider1, order.orderId, input)).rejects.toThrow(
    'RATING_NOT_ALLOWED',
  );
  const id = await ratings.create(w.customer, order.orderId, input);
  await expect(ratings.create(w.customer, order.orderId, input)).rejects.toThrow('RATING_EXISTS');
  await ratings.edit(w.customer, order.orderId, id, { stars: 2, comment: 'again' });
  const tickets = await sql<{
    n: string;
  }>`SELECT COUNT(*)::text AS n FROM support_tickets WHERE incident_key=${`rating:${id}`}`.execute(
    db.db,
  );
  expect(tickets.rows[0]?.n).toBe('1');
  expect(await ratings.aggregate('ORDER', order.orderId)).toEqual({ count: 1, average: 2 });
});

let sharedWorld: Awaited<ReturnType<typeof seedDispatchWorld>> | null = null;
async function world() {
  if (!sharedWorld) sharedWorld = await seedDispatchWorld(db);
  return sharedWorld;
}

function productRatingsConfig(minCount = 1) {
  return {
    get: async (key: string) =>
      ({
        ratingWindowHours: 168,
        ratingEditHours: 24,
        ratingAggregateMinimumCount: minCount,
        lowRatingThreshold: 2,
        supportFirstResponseSlaHours: 4,
        supportResolutionSlaHours: 24,
      })[key],
  } as unknown as AppConfig;
}

async function seedVariant(): Promise<string> {
  const category = uuidV7();
  const product = uuidV7();
  const variant = uuidV7();
  await sql`INSERT INTO catalog_categories(id,name) VALUES(${category}::uuid,'Dairy')`.execute(
    db.db,
  );
  await sql`INSERT INTO catalog_products(id,category_id,name,normalized_name,published) VALUES(${product}::uuid,${category}::uuid,'Milk','milk',true)`.execute(
    db.db,
  );
  await sql`INSERT INTO catalog_variants(id,product_id,name,sku) VALUES(${variant}::uuid,${product}::uuid,'500 ml',${variant})`.execute(
    db.db,
  );
  return variant;
}

async function seedCustomer(name: string): Promise<string> {
  const id = uuidV7();
  await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${id}::uuid,'CUSTOMER',${id},${`${id}@example.invalid`},${name})`.execute(
    db.db,
  );
  await sql`INSERT INTO customer_profiles(user_id) VALUES(${id}::uuid)`.execute(db.db);
  return id;
}

async function deliveredOrderWith(
  store: string,
  customer: string,
  variantId: string,
  deliveredHoursAgo = 1,
): Promise<string> {
  const orderId = uuidV7();
  await sql`INSERT INTO orders(id,order_number,user_id,store_id,address_snapshot,status,payment_status,payment_method,currency,subtotal_paise,total_paise,amount_due_paise,tip_paise,placed_at,confirmed_at,delivered_at)
    VALUES(${orderId}::uuid,${('ORD-' + orderId.replaceAll('-', '').slice(-12)).toUpperCase()},${customer}::uuid,${store}::uuid,'{}'::jsonb,'DELIVERED','PAID','GATEWAY','INR',45000,47000,47000,2000,clock_timestamp(),clock_timestamp(),clock_timestamp() - ${deliveredHoursAgo} * interval '1 hour')`.execute(
    db.db,
  );
  await sql`INSERT INTO order_items(id,order_id,variant_id,name_snapshot,ordered_qty,fulfilled_qty,unit_price_paise,mrp_paise,tax_rate_bps,hsn_code,line_status)
    VALUES(${uuidV7()}::uuid,${orderId}::uuid,${variantId}::uuid,'Milk 500 ml',1,1,45000,45000,500,'0401','FULFILLED')`.execute(
    db.db,
  );
  return orderId;
}

it('product direct submit: eligible delivered order creates, duplicate and no-order rejected, low rating tickets', async () => {
  const w = await world();
  const variant = await seedVariant();
  const ratings = new PostgresRatings(db.db, productRatingsConfig());
  // No delivered order yet -> not eligible.
  await expect(ratings.createForProduct(w.customer, variant, { stars: 5 })).rejects.toThrow(
    'RATING_NOT_ALLOWED',
  );
  await deliveredOrderWith(w.store, w.customer, variant);
  const id = await ratings.createForProduct(w.customer, variant, {
    stars: 1,
    comment: 'bad <b>milk</b>',
  });
  await expect(ratings.createForProduct(w.customer, variant, { stars: 5 })).rejects.toThrow(
    'RATING_EXISTS',
  );
  const tickets = await sql<{
    n: string;
  }>`SELECT COUNT(*)::text AS n FROM support_tickets WHERE incident_key=${`rating:${id}`}`.execute(
    db.db,
  );
  expect(tickets.rows[0]?.n).toBe('1');
  const row = await sql<{
    comment: string;
  }>`SELECT comment FROM ratings WHERE id=${id}::uuid`.execute(db.db);
  expect(row.rows[0]?.comment).toContain('&lt;b&gt;');
});

it('product direct submit: expired window rejected', async () => {
  const w = await world();
  const variant = await seedVariant();
  const ratings = new PostgresRatings(db.db, productRatingsConfig());
  await deliveredOrderWith(w.store, w.customer, variant, 200);
  await expect(ratings.createForProduct(w.customer, variant, { stars: 4 })).rejects.toThrow(
    'RATING_WINDOW_EXPIRED',
  );
});

it('product reviews list: hidden excluded, newest first, mine flag, cursor pagination', async () => {
  const w = await world();
  const variant = await seedVariant();
  const other = await seedCustomer('Priya Sharma');
  const ratings = new PostgresRatings(db.db, productRatingsConfig());
  await deliveredOrderWith(w.store, w.customer, variant);
  const mineId = await ratings.createForProduct(w.customer, variant, { stars: 4, comment: 'mine' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await deliveredOrderWith(w.store, other, variant);
  const otherId = await ratings.createForProduct(other, variant, { stars: 5, comment: 'theirs' });

  const firstPage = await ratings.listProductReviews(w.customer, variant, undefined, 1);
  expect(firstPage.items).toHaveLength(1);
  expect(firstPage.items[0]?.id).toBe(otherId);
  expect(firstPage.items[0]?.mine).toBe(false);
  expect(firstPage.items[0]?.raterName).toBe('Priya Sharma');
  expect(firstPage.nextCursor).toBe(otherId);

  const secondPage = await ratings.listProductReviews(
    w.customer,
    variant,
    firstPage.nextCursor ?? undefined,
    20,
  );
  expect(secondPage.items.map((r) => r.id)).toEqual([mineId]);
  expect(secondPage.items[0]?.mine).toBe(true);
  expect(secondPage.nextCursor).toBeNull();

  await ratings.moderate(w.admin, otherId, true, 'spam');
  const afterModeration = await ratings.listProductReviews(w.customer, variant);
  expect(afterModeration.items.map((r) => r.id)).toEqual([mineId]);
});

it('product aggregate: variantIds union across family with minimum-count suppression on combined count', async () => {
  const w = await world();
  const variantA = await seedVariant();
  const variantB = await seedVariant();
  const other = await seedCustomer('Asha Rao');
  const ratings = new PostgresRatings(db.db, productRatingsConfig(2));
  await deliveredOrderWith(w.store, w.customer, variantA);
  await ratings.createForProduct(w.customer, variantA, { stars: 4 });
  // Single target below minimum -> suppressed.
  expect(await ratings.aggregate('PRODUCT', variantA)).toBeNull();
  await deliveredOrderWith(w.store, other, variantB);
  await ratings.createForProduct(other, variantB, { stars: 2 });
  // Union across the family reaches the minimum (4+2)/2 = 3.
  expect(await ratings.aggregate('PRODUCT', variantA, [variantA, variantB])).toEqual({
    count: 2,
    average: 3,
  });
  expect(await ratings.aggregate('PRODUCT', variantB)).toBeNull();
});
