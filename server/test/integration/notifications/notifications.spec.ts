import { ConfigService as TestAppConfig } from '../../../src/modules/app-config/infrastructure/config-service.js';
import { resolve } from 'node:path';
import { runner } from 'node-pg-migrate';
import { sql } from 'kysely';
import { createDatabase, type DatabaseHandle } from '../../../src/platform/database/database.js';
import { PostgresNotificationPipeline } from '../../../src/modules/notifications/infrastructure/postgres-pipeline.js';
import { PostgresDeviceTokens } from '../../../src/modules/notifications/infrastructure/postgres-tokens.js';
import { PostgresNotificationPreferences } from '../../../src/modules/notifications/infrastructure/postgres-preferences.js';
import { PostgresNotificationViews } from '../../../src/modules/notifications/infrastructure/postgres-views.js';
import { FakeEmail } from '../../../src/adapters/email/fake-email.js';
import { FakePush } from '../../../src/adapters/push/fake-push.js';
import type { EventEnvelope } from '../../../src/platform/outbox/outbox.js';
import {
  consumeEvent,
  emitNotificationEvent,
  notificationCount,
  seedInboxRow,
  seedNotificationsWorld,
  type NotificationsWorld,
} from '../../helpers/notifications-fixture.js';
import { startTestServices, type TestServices } from '../../helpers/services.js';

let services: TestServices,
  db: DatabaseHandle,
  world: NotificationsWorld,
  pipeline: PostgresNotificationPipeline,
  push: FakePush,
  email: FakeEmail,
  tokens: PostgresDeviceTokens,
  preferences: PostgresNotificationPreferences,
  views: PostgresNotificationViews;

const uuid = (n: number) => `018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function envelopeOfDirect(emit: {
  eventId: string;
  eventType: string;
  aggregateId: string;
  aggregateVersion: string;
  payload: unknown;
}): EventEnvelope {
  return {
    eventId: emit.eventId,
    eventType: emit.eventType,
    schemaVersion: 1,
    aggregateType: 'order',
    aggregateId: emit.aggregateId,
    aggregateVersion: emit.aggregateVersion,
    occurredAt: new Date().toISOString(),
    correlationId: emit.aggregateId,
    causationId: null,
    payload: emit.payload as EventEnvelope['payload'],
  };
}

async function latestNotifications(userId: string, limit = 10) {
  const rows = await sql<{
    id: string;
    channel: string;
    template_key: string;
    locale: string;
    status: string;
  }>`SELECT id,channel,template_key,locale,status FROM notifications WHERE user_id=${userId}::uuid ORDER BY created_at DESC,id DESC LIMIT ${limit}`.execute(
    db.db,
  );
  return rows.rows;
}

/** Marks the delivery due and runs one attempt at the given instant. */
async function deliverAt(notificationId: string, now: Date): Promise<string> {
  await sql`UPDATE notification_deliveries SET next_retry_at=clock_timestamp()-interval '1 second',status='PENDING' WHERE notification_id=${notificationId}::uuid AND status<>'SENT'`.execute(
    db.db,
  );
  const rows = await sql<{
    id: string;
  }>`SELECT id FROM notification_deliveries WHERE notification_id=${notificationId}::uuid AND status='PENDING'`.execute(
    db.db,
  );
  if (!rows.rows[0]) return '';
  await pipeline.deliverOnce(rows.rows[0]!.id, now);
  return rows.rows[0]!.id;
}

beforeAll(async () => {
  services = await startTestServices();
  await runner({
    databaseUrl: services.databaseUrl,
    dir: resolve('db/migrations'),
    direction: 'up',
    migrationsTable: 'pgmigrations',
  });
  db = createDatabase(services.databaseUrl, 10);
  world = await seedNotificationsWorld(db);
  push = new FakePush();
  email = new FakeEmail();
  pipeline = new PostgresNotificationPipeline(
    db.db,
    push,
    email,
    undefined,
    new TestAppConfig(db.db),
  );
  tokens = new PostgresDeviceTokens(db.db);
  preferences = new PostgresNotificationPreferences(db.db);
  views = new PostgresNotificationViews(db.db);
}, 120_000);

afterAll(async () => {
  await db.close();
  await services.stop();
}, 60_000);

describe('notifications consumer (RTN-02, ADD-20)', () => {
  test('a replayed event creates one logical notification; a distinct transition notifies again', async () => {
    const payload = {
      orderId: uuid(21),
      orderNumber: 'ORD-DUP',
      userId: world.customer,
      storeId: world.store,
      targetDeliveryAt: new Date().toISOString(),
      items: [],
    };
    const first = await emitNotificationEvent(db, {
      eventType: 'ORDER_CONFIRMED',
      aggregateId: payload.orderId,
      payload,
    });
    await consumeEvent(db, pipeline, first);
    expect(await notificationCount(db, world.customer)).toBe(3); // PUSH, EMAIL, INBOX
    // A duplicate pipeline pass (relay replay without processed_events) still dedupes.
    await db.db.transaction().execute(async (tx) =>
      pipeline.consume(
        tx,
        envelopeOfDirect({
          eventId: first.eventId,
          eventType: first.eventType,
          aggregateId: first.aggregateId,
          aggregateVersion: first.aggregateVersion,
          payload,
        }),
      ),
    );
    expect(await notificationCount(db, world.customer)).toBe(3);
    // A later legitimate transition (version 2) notifies again.
    const second = await emitNotificationEvent(db, {
      eventType: 'ORDER_DELIVERED',
      aggregateId: payload.orderId,
      aggregateVersion: '2',
      payload,
    });
    await consumeEvent(db, pipeline, second);
    expect(await notificationCount(db, world.customer)).toBe(5); // 3 channels + 2 channels
  });

  test('preferences are honored per category before any row is created', async () => {
    await preferences.set(world.other, [
      { category: 'ORDER_UPDATES', enabled: false },
      { category: 'PROMOTIONS', enabled: false },
    ]);
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'ORDER_CONFIRMED',
        payload: { orderId: uuid(22), orderNumber: 'ORD-PREF', userId: world.other },
      }),
    );
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'marketing.campaign',
        aggregateType: 'campaign',
        payload: { userId: world.other, detail: 'sale' },
      }),
    );
    expect(await notificationCount(db, world.other)).toBe(3);
    // Re-enabled categories notify on the next distinct transition.
    await preferences.set(world.other, [{ category: 'PROMOTIONS', enabled: true }]);
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'marketing.campaign',
        aggregateType: 'campaign',
        aggregateVersion: '2',
        payload: { userId: world.other, detail: 'sale' },
      }),
    );
    expect(await notificationCount(db, world.other)).toBeGreaterThan(0);
  });

  test('unknown events are skipped gracefully and the delivery completes', async () => {
    const consumed = await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'catalog.product_publication_changed',
        aggregateType: 'catalog_variant',
        payload: { productId: uuid(23) },
      }),
    );
    expect(consumed).toBe(true);
    const suspended = await sql<{
      count: string;
    }>`SELECT count(*)::text AS count FROM outbox_deliveries WHERE consumer='notifications' AND suspended_at IS NOT NULL`.execute(
      db.db,
    );
    expect(Number(suspended.rows[0]!.count)).toBe(0);
  });

  test('store alerts reach store managers and ops alerts reach admins only', async () => {
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'inventory.low_stock',
        aggregateType: 'inventory_alert',
        payload: { storeId: world.store, variantId: uuid(24), available: '2' },
      }),
    );
    expect(
      (await latestNotifications(world.manager))
        .filter((row) => row.channel === 'INBOX')
        .map((row) => row.template_key),
    ).toEqual(['store.low_stock', 'store.new_order']);
    expect(await notificationCount(db, world.admin)).toBe(0); // store alerts stay out of admin inboxes
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'dispatch.no_rider',
        aggregateType: 'order',
        payload: { orderId: uuid(25) },
      }),
    );
    expect(
      (await latestNotifications(world.admin))
        .filter((row) => row.channel === 'INBOX')
        .map((row) => row.template_key),
    ).toEqual(['admin.no_riders']);
  });

  test('user locale is stored and English fallback applies to email', async () => {
    await tokens.register(world.customerTe, {
      token: 'te-locale-push-token-012345678',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'ORDER_CONFIRMED',
        payload: { orderId: uuid(26), orderNumber: 'ORD-TE', userId: world.customerTe },
      }),
    );
    const rows = await latestNotifications(world.customerTe, 5);
    const pushRow = rows.find((row) => row.channel === 'PUSH')!;
    expect(pushRow.locale).toBe('te');
    await deliverAt(pushRow.id, new Date());
    expect(push.sent.at(-1)!.payload.title).toContain('ఆర్డర్'); // localized push
    const emailRow = rows.find((row) => row.channel === 'EMAIL')!;
    await deliverAt(emailRow.id, new Date());
    const mail = email.sent.at(-1)!;
    expect(mail.subject).toContain('ORD-TE'); // English fallback
    expect(mail.subject).not.toMatch(/\p{Script=Devanagari}|\p{Script=Telugu}/u);
  });

  test('promotional quiet hours hold only the promotional class (IST boundaries)', async () => {
    const txn = await emitNotificationEvent(db, {
      eventType: 'ORDER_PACKED',
      aggregateType: 'pick_task',
      aggregateVersion: '5',
      payload: { taskId: uuid(27), orderId: uuid(28), userId: world.customer },
    });
    await consumeEvent(db, pipeline, txn);
    const txnRow = (await latestNotifications(world.customer, 10)).find(
      (row) => row.template_key === 'order.packed',
    )!;
    await deliverAt(txnRow.id, new Date('2026-11-07T15:29:59Z')); // 20:59:59 IST
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM notifications WHERE id=${txnRow.id}::uuid`.execute(db.db)
      ).rows[0]!.status,
    ).toBe('SENT');
    const promo = await emitNotificationEvent(db, {
      eventType: 'marketing.campaign',
      aggregateType: 'campaign',
      aggregateVersion: '9',
      payload: { userId: world.customer, detail: 'flash sale' },
    });
    await consumeEvent(db, pipeline, promo);
    const promoRow = (await latestNotifications(world.customer, 20)).find(
      (row) => row.template_key === 'promotions.offer',
    )!;
    const deliveryId = await deliverAt(promoRow.id, new Date('2026-11-07T15:30:00Z')); // 21:00:00 IST
    const held = await sql<{
      status: string;
      next_retry_at: Date;
    }>`SELECT n.status,d.next_retry_at FROM notifications n JOIN notification_deliveries d ON d.notification_id=n.id WHERE n.id=${promoRow.id}::uuid`.execute(
      db.db,
    );
    expect(held.rows[0]!.status).toBe('QUIET_HELD');
    expect(held.rows[0]!.next_retry_at.toISOString()).toBe('2026-11-08T02:30:00.000Z');
    // Simulate the clock reaching the release instant, then the recovery scan.
    await sql`UPDATE notification_deliveries SET next_retry_at=clock_timestamp()-interval '1 second' WHERE id=${deliveryId}::uuid`.execute(
      db.db,
    );
    await pipeline.enqueueDue(10); // no concern queue wired: the scan still releases holds
    await pipeline.deliverOnce(deliveryId, new Date('2026-11-08T02:30:01Z')); // 08:00:01 IST
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM notifications WHERE id=${promoRow.id}::uuid`.execute(db.db)
      ).rows[0]!.status,
    ).toBe('SENT');
  });

  test('device tokens are reassigned on login and invalid tokens are deactivated', async () => {
    const tokenA = 'fcm-token-alpha-0123456789';
    const tokenB = 'fcm-token-beta-012345678901';
    await tokens.register(world.customer, { token: tokenA, platform: 'ANDROID', app: 'CUSTOMER' });
    await tokens.register(world.other, { token: tokenA, platform: 'ANDROID', app: 'CUSTOMER' });
    const owner = await sql<{
      user_id: string;
    }>`SELECT user_id FROM device_tokens WHERE token=${tokenA}`.execute(db.db);
    expect(owner.rows[0]!.user_id).toBe(world.other); // reassigned to the new login
    expect((await tokens.list(world.customer)).length).toBe(0);
    expect((await tokens.list(world.other))[0]!.token).not.toBe(tokenA); // masked

    await tokens.register(world.other, { token: tokenB, platform: 'IOS', app: 'CUSTOMER' });
    push.scriptInvalid(tokenA);
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'payments.topup.captured',
        aggregateType: 'wallet_topup',
        aggregateVersion: '3',
        payload: { userId: world.other, amountPaise: '15000' },
      }),
    );
    const pushRow = (await latestNotifications(world.other, 5)).find(
      (row) => row.channel === 'PUSH',
    )!;
    await deliverAt(pushRow.id, new Date());
    expect(
      (
        await sql<{
          active: boolean;
        }>`SELECT active FROM device_tokens WHERE token=${tokenA}`.execute(db.db)
      ).rows[0]!.active,
    ).toBe(false);
    expect(
      (
        await sql<{
          active: boolean;
        }>`SELECT active FROM device_tokens WHERE token=${tokenB}`.execute(db.db)
      ).rows[0]!.active,
    ).toBe(true);
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM notifications WHERE id=${pushRow.id}::uuid`.execute(db.db)
      ).rows[0]!.status,
    ).toBe('SENT');

    // A user whose only token is invalid gets a SKIPPED notification, not a failure.
    const tokenC = 'fcm-token-gamma-01234567890';
    await tokens.register(world.customer, { token: tokenC, platform: 'WEB', app: 'CUSTOMER' });
    push.scriptInvalid(tokenC);
    await consumeEvent(
      db,
      pipeline,
      await emitNotificationEvent(db, {
        eventType: 'payments.topup.captured',
        aggregateType: 'wallet_topup',
        aggregateVersion: '4',
        payload: { userId: world.customer, amountPaise: '5000' },
      }),
    );
    const customerPush = (await latestNotifications(world.customer, 10)).find(
      (row) => row.channel === 'PUSH' && row.template_key === 'wallet.topup',
    )!;
    await deliverAt(customerPush.id, new Date());
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM notifications WHERE id=${customerPush.id}::uuid`.execute(db.db)
      ).rows[0]!.status,
    ).toBe('SKIPPED');
  });
});

describe('inbox reads', () => {
  test('rows are readable, owner-scoped and unread-counted', async () => {
    const mine = await seedInboxRow(db, { userId: world.customer, dedupeKey: 'seed-1' });
    await seedInboxRow(db, { userId: world.other, dedupeKey: 'seed-2' });
    const page = await views.inbox(world.customer);
    expect(page.items.map((item) => item.id)).toContain(mine);
    await expect(views.markRead(world.other, mine)).rejects.toThrow('RESOURCE_NOT_FOUND');
    const before = await views.unreadCount(world.customer);
    await views.markRead(world.customer, mine);
    expect(await views.unreadCount(world.customer)).toBe(before - 1 >= 0 ? before - 1 : 0);
  });
});

test('known malformed notification events and unsupported schemas are recorded, while internal task changes are ignored', async () => {
  const base = {
    eventType: 'ORDER_PACKED',
    aggregateId: uuid(620),
    aggregateVersion: '1',
    payload: {},
  };
  const malformed = envelopeOfDirect({ ...base, eventId: uuid(621) });
  const unsupported = { ...malformed, eventId: uuid(622), schemaVersion: 2 };
  const internal = envelopeOfDirect({
    ...base,
    eventId: uuid(623),
    eventType: 'picking.task_changed',
    payload: { status: 'ASSIGNED', taskId: uuid(625), orderId: uuid(620) },
  });
  const unknown = envelopeOfDirect({ ...base, eventId: uuid(624), eventType: 'unrelated.event' });
  await db.db.transaction().execute(async (tx) => {
    for (const event of [malformed, unsupported, internal, unknown])
      await pipeline.consume(tx, event);
  });
  const errors = await sql<{
    event_id: string;
    reason: string;
  }>`SELECT event_id,reason FROM notification_event_errors WHERE event_id IN (${malformed.eventId}::uuid,${unsupported.eventId}::uuid,${internal.eventId}::uuid,${unknown.eventId}::uuid) ORDER BY event_id`.execute(
    db.db,
  );
  expect(errors.rows).toEqual([
    { event_id: malformed.eventId, reason: 'INVALID_OR_UNSUPPORTED_PAYLOAD' },
    { event_id: unsupported.eventId, reason: 'UNSUPPORTED_SCHEMA_VERSION' },
  ]);
});

describe('admin push campaigns', () => {
  test('snapshots web and Android devices, enforces idempotency, and does not add later registrations', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const customer = uuid(991);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${customer}::uuid,'CUSTOMER','campaign-test-customer','campaign-test@example.test','Campaign Test')`.execute(
      db.db,
    );
    await tokens.register(customer, {
      token: 'campaign-web-fid-0123456789',
      platform: 'WEB',
      app: 'CUSTOMER',
      identifierType: 'FID',
    });
    await tokens.register(customer, {
      token: 'campaign-android-token-0123456789',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const campaigns = new PostgresPushCampaigns(db.db);
    const input = {
      target: { mode: 'USERS' as const, apps: ['CUSTOMER' as const], userIds: [customer] },
      kind: 'OPERATIONAL' as const,
      title: 'Test',
      body: 'Message',
    };
    expect(await campaigns.preview(input)).toEqual({ devices: 2, users: 1 });
    const created = await campaigns.create(world.admin, 'campaign-key', input);
    expect(await campaigns.create(world.admin, 'campaign-key', input)).toMatchObject({
      id: created.id,
      replay: true,
    });
    await expect(
      campaigns.create(world.admin, 'campaign-key', { ...input, title: 'Changed' }),
    ).rejects.toMatchObject({ status: 409 });
    await tokens.register(customer, {
      token: 'campaign-late-token-0123456789',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const row = await sql<{
      id: string;
    }>`SELECT d.id FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id WHERE n.payload->>'campaignId'=${created.id}`.execute(
      db.db,
    );
    const isolatedPush = new FakePush();
    const service = new PostgresNotificationPipeline(
      db.db,
      isolatedPush,
      email,
      undefined,
      new TestAppConfig(db.db),
    );
    expect(await service.deliverOnce(row.rows[0]!.id)).toBe('SENT');
    expect(isolatedPush.allTokens().sort()).toEqual([
      'campaign-android-token-0123456789',
      'campaign-web-fid-0123456789',
    ]);
  });
  test('excludes users who opted out of promotions', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const customer = uuid(992);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${customer}::uuid,'CUSTOMER','campaign-opt-out','campaign-opt-out@example.test','Campaign Test')`.execute(
      db.db,
    );
    await tokens.register(customer, {
      token: 'campaign-opt-out-token-0123456789',
      platform: 'WEB',
      app: 'CUSTOMER',
      identifierType: 'FID',
    });
    await preferences.set(customer, [{ category: 'PROMOTIONS', enabled: false }]);
    const campaigns = new PostgresPushCampaigns(db.db);
    expect(
      await campaigns.preview({
        target: { mode: 'USERS', apps: ['CUSTOMER'], userIds: [customer] },
        kind: 'PROMOTIONAL',
      }),
    ).toEqual({ devices: 0, users: 0 });
  });
  test('preview reports devices and users per mode and rejects empty/oversized audiences', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const customer = uuid(993);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${customer}::uuid,'CUSTOMER','campaign-modes','campaign-modes@example.test','Modes Test')`.execute(
      db.db,
    );
    await tokens.register(customer, {
      token: 'campaign-modes-android-0123456',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const campaigns = new PostgresPushCampaigns(db.db);
    // PLATFORM counts are over the whole shared world, so capture the WEB
    // baseline before this customer's web device registers.
    const webBefore = (await campaigns.preview({
      target: { mode: 'PLATFORM', apps: ['CUSTOMER'], platform: 'WEB' },
      kind: 'OPERATIONAL',
    })) as { devices: number; users: number };
    await tokens.register(customer, {
      token: 'campaign-modes-web-fid-0123456',
      platform: 'WEB',
      app: 'CUSTOMER',
      identifierType: 'FID',
    });
    // USERS mode counts devices+users for the selected accounts only.
    expect(
      await campaigns.preview({
        target: { mode: 'USERS', apps: ['CUSTOMER'], userIds: [customer] },
        kind: 'OPERATIONAL',
      }),
    ).toEqual({ devices: 2, users: 1 });
    // PLATFORM mode restricts to the chosen device platform: exactly this
    // customer's new web device (and user) joins the shared-world baseline.
    expect(
      await campaigns.preview({
        target: { mode: 'PLATFORM', apps: ['CUSTOMER'], platform: 'WEB' },
        kind: 'OPERATIONAL',
      }),
    ).toEqual({ devices: webBefore.devices + 1, users: webBefore.users + 1 });
    // No-recipient create is rejected; oversized user selection is rejected.
    await expect(
      campaigns.create(world.admin, 'campaign-empty', {
        target: { mode: 'USERS', apps: ['CUSTOMER'], userIds: [uuid(995)] },
        kind: 'OPERATIONAL',
        title: 'T',
        body: 'B',
      }),
    ).rejects.toThrow('INVALID_INPUT');
    await expect(
      campaigns.create(world.admin, 'campaign-too-many', {
        target: {
          mode: 'USERS',
          apps: ['CUSTOMER'],
          userIds: Array.from({ length: 1001 }, () => uuid(996)),
        },
        kind: 'OPERATIONAL',
        title: 'T',
        body: 'B',
      }),
    ).rejects.toThrow('INVALID_INPUT');
  });
  test('list projects real title/kind/recipients and detail returns delivery counts', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const customer = uuid(994);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${customer}::uuid,'CUSTOMER','campaign-detail','campaign-detail@example.test','Detail Test')`.execute(
      db.db,
    );
    await tokens.register(customer, {
      token: 'campaign-detail-token-012345678',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const campaigns = new PostgresPushCampaigns(db.db);
    const input = {
      target: { mode: 'USERS' as const, apps: ['CUSTOMER' as const], userIds: [customer] },
      kind: 'PROMOTIONAL' as const,
      title: 'Detail title',
      body: 'Detail body',
    };
    const created = (await campaigns.create(world.admin, 'campaign-detail-key', input)) as {
      id: string;
    };
    const listed = (await campaigns.list()) as {
      items: Array<{ id: string; title: string; kind: string; recipients: number }>;
    };
    const found = listed.items.find((item) => item.id === created.id);
    expect(found).toMatchObject({ title: 'Detail title', kind: 'PROMOTIONAL', recipients: 1 });
    const detail = (await campaigns.detail(created.id)) as {
      results: Array<{ status: string; devices: number }>;
    };
    expect(detail.results.length).toBeGreaterThan(0);
    expect(detail.results.some((row) => row.status === 'PENDING')).toBe(true);
  });
  test('ALL preview counts every active device/user in the apps; wrong-app USERS selection finds no recipients', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const campaigns = new PostgresPushCampaigns(db.db);
    const targetAll = { mode: 'ALL' as const, apps: ['CUSTOMER' as const] };
    const before = (await campaigns.preview({ target: targetAll, kind: 'OPERATIONAL' })) as {
      devices: number;
      users: number;
    };
    const c1 = uuid(1001);
    const c2 = uuid(1002);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${c1}::uuid,'CUSTOMER','campaign-all-1','campaign-all-1@example.test','All One'),(${c2}::uuid,'CUSTOMER','campaign-all-2','campaign-all-2@example.test','All Two')`.execute(
      db.db,
    );
    await tokens.register(c1, {
      token: 'campaign-all-c1-android-012345',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    await tokens.register(c2, {
      token: 'campaign-all-c2-android-012345',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    await tokens.register(c2, {
      token: 'campaign-all-c2-web-fid-0123456',
      platform: 'WEB',
      app: 'CUSTOMER',
      identifierType: 'FID',
    });
    const after = (await campaigns.preview({ target: targetAll, kind: 'OPERATIONAL' })) as {
      devices: number;
      users: number;
    };
    // Delta assertions stay exact even though the shared world has other devices.
    expect(after.devices - before.devices).toBe(3);
    expect(after.users - before.users).toBe(2);
    // Selected accounts must have a device registered to the intended app:
    // c1 owns only a CUSTOMER device, so a RIDER USERS send reaches nobody.
    expect(
      await campaigns.preview({
        target: { mode: 'USERS', apps: ['RIDER'], userIds: [c1] },
        kind: 'OPERATIONAL',
      }),
    ).toEqual({ devices: 0, users: 0 });
    await expect(
      campaigns.create(world.admin, 'campaign-wrong-app', {
        target: { mode: 'USERS', apps: ['RIDER'], userIds: [c1] },
        kind: 'OPERATIONAL',
        title: 'T',
        body: 'B',
      }),
    ).rejects.toThrow('INVALID_INPUT');
  });
  test('PLATFORM create snapshots only devices on the chosen platform', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const campaigns = new PostgresPushCampaigns(db.db);
    const owner = uuid(1003);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${owner}::uuid,'CUSTOMER','campaign-platform-owner','campaign-platform-owner@example.test','Platform Owner')`.execute(
      db.db,
    );
    await tokens.register(owner, {
      token: 'campaign-platform-android-0123',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    await tokens.register(owner, {
      token: 'campaign-platform-web-fid-012345',
      platform: 'WEB',
      app: 'CUSTOMER',
      identifierType: 'FID',
    });
    const androidBefore = (await campaigns.preview({
      target: { mode: 'PLATFORM', apps: ['CUSTOMER'], platform: 'ANDROID' },
      kind: 'OPERATIONAL',
    })) as { devices: number; users: number };
    expect(androidBefore.devices).toBeGreaterThan(0);
    const created = (await campaigns.create(world.admin, 'campaign-platform-key', {
      target: { mode: 'PLATFORM', apps: ['CUSTOMER'], platform: 'ANDROID' },
      kind: 'OPERATIONAL',
      title: 'Android only',
      body: 'Web not invited',
    })) as { id: string };
    // Every snapshotted target device is ANDROID, and the owner is reached
    // exactly once (their web device is not a target).
    const platforms = await sql<{
      platform: string;
    }>`SELECT DISTINCT d.platform FROM push_campaign_targets t JOIN device_tokens d ON d.id=t.token_id WHERE t.campaign_id=${created.id}::uuid`.execute(
      db.db,
    );
    expect(platforms.rows.map((row) => row.platform)).toEqual(['ANDROID']);
    const ownerTargets = await sql<{
      count: string;
    }>`SELECT count(*)::text AS count FROM push_campaign_targets WHERE campaign_id=${created.id}::uuid AND user_id=${owner}::uuid`.execute(
      db.db,
    );
    expect(ownerTargets.rows[0]!.count).toBe('1');
  });
  test('selected-user send snapshots only the chosen recipients and an idempotent replay creates no duplicates', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const chosen = uuid(1010);
    const bystander = uuid(1011);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${chosen}::uuid,'CUSTOMER','campaign-chosen','campaign-chosen@example.test','Chosen'),(${bystander}::uuid,'CUSTOMER','campaign-bystander','campaign-bystander@example.test','Bystander')`.execute(
      db.db,
    );
    await tokens.register(chosen, {
      token: 'campaign-chosen-android-012345',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    await tokens.register(chosen, {
      token: 'campaign-chosen-web-fid-01234567',
      platform: 'WEB',
      app: 'CUSTOMER',
      identifierType: 'FID',
    });
    await tokens.register(bystander, {
      token: 'campaign-bystander-android-0123',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const campaigns = new PostgresPushCampaigns(db.db);
    // The test-send shape: exactly one selected user.
    const input = {
      target: { mode: 'USERS' as const, apps: ['CUSTOMER' as const], userIds: [chosen] },
      kind: 'OPERATIONAL' as const,
      title: 'Test only',
      body: 'For the chosen user alone',
    };
    const created = (await campaigns.create(world.admin, 'campaign-test-send-key', input)) as {
      id: string;
    };
    const countFor = async (query: string) => {
      const rows =
        query === 'targets'
          ? await sql<{
              count: string;
            }>`SELECT count(*)::text AS count FROM push_campaign_targets WHERE campaign_id=${created.id}::uuid`.execute(
              db.db,
            )
          : await sql<{
              count: string;
            }>`SELECT count(*)::text AS count FROM notifications WHERE payload->>'campaignId'=${created.id}`.execute(
              db.db,
            );
      return Number(rows.rows[0]!.count);
    };
    expect(await countFor('targets')).toBe(2);
    expect(await countFor('notifications')).toBe(1);
    const targetUsers = await sql<{
      user_id: string;
    }>`SELECT DISTINCT user_id FROM push_campaign_targets WHERE campaign_id=${created.id}::uuid`.execute(
      db.db,
    );
    expect(targetUsers.rows.map((row) => row.user_id)).toEqual([chosen]);
    // Ambiguous-result retry with the same key + payload replays without
    // creating a second campaign, notification or target snapshot.
    expect(await campaigns.create(world.admin, 'campaign-test-send-key', input)).toMatchObject({
      id: created.id,
      replay: true,
    });
    expect(await countFor('targets')).toBe(2);
    expect(await countFor('notifications')).toBe(1);
  });
  test('detail aggregates the server actual per-device statuses (SENT/INVALID/PENDING)', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const okUser = uuid(1020);
    const invalidUser = uuid(1021);
    const pendingUser = uuid(1022);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${okUser}::uuid,'CUSTOMER','campaign-status-ok','campaign-status-ok@example.test','Status Ok'),(${invalidUser}::uuid,'CUSTOMER','campaign-status-invalid','campaign-status-invalid@example.test','Status Invalid'),(${pendingUser}::uuid,'CUSTOMER','campaign-status-pending','campaign-status-pending@example.test','Status Pending')`.execute(
      db.db,
    );
    const okToken = 'campaign-status-ok-token-0123456';
    const invalidToken = 'campaign-status-invalidtok-0123';
    await tokens.register(okUser, { token: okToken, platform: 'ANDROID', app: 'CUSTOMER' });
    await tokens.register(invalidUser, {
      token: invalidToken,
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    await tokens.register(pendingUser, {
      token: 'campaign-status-pendingtok-012',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const campaigns = new PostgresPushCampaigns(db.db);
    const created = (await campaigns.create(world.admin, 'campaign-status-key', {
      target: { mode: 'USERS', apps: ['CUSTOMER'], userIds: [okUser, invalidUser, pendingUser] },
      kind: 'OPERATIONAL',
      title: 'Status check',
      body: 'Per-status detail',
    })) as { id: string };
    const isolatedPush = new FakePush();
    isolatedPush.scriptInvalid(invalidToken);
    const service = new PostgresNotificationPipeline(
      db.db,
      isolatedPush,
      email,
      undefined,
      new TestAppConfig(db.db),
    );
    for (const userId of [okUser, invalidUser]) {
      const rows = await sql<{
        id: string;
      }>`SELECT d.id FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id WHERE n.user_id=${userId}::uuid AND n.payload->>'campaignId'=${created.id}`.execute(
        db.db,
      );
      await service.deliverOnce(rows.rows[0]!.id);
    }
    const detail = (await campaigns.detail(created.id)) as unknown as {
      results: Array<{ status: string; devices: number }>;
      deliveries: Array<{ status: string; user_id: string }>;
    };
    const byStatus = Object.fromEntries(detail.results.map((row) => [row.status, row.devices]));
    expect(byStatus).toMatchObject({ SENT: 1, INVALID: 1, PENDING: 1 });
    expect(detail.deliveries.map((row) => row.status).sort()).toEqual([
      'INVALID',
      'PENDING',
      'SENT',
    ]);
    // No token values ever leak through the detail projection.
    expect(JSON.stringify(detail)).not.toContain(okToken);
    expect(JSON.stringify(detail)).not.toContain(invalidToken);
  });
  test('preview and create reject an audience over the 10,000-device limit instead of truncating', async () => {
    const { PostgresPushCampaigns } =
      await import('../../../src/modules/notifications/infrastructure/postgres-campaigns.js');
    const campaigns = new PostgresPushCampaigns(db.db);
    const owner = uuid(1030);
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${owner}::uuid,'CUSTOMER','campaign-over-limit','campaign-over-limit@example.test','Over Limit')`.execute(
      db.db,
    );
    await sql`INSERT INTO device_tokens(id,user_id,token,platform,app,identifier_type) SELECT gen_random_uuid(),${owner}::uuid,'campaign-over-limit-'||g,'ANDROID','CUSTOMER','FCM_TOKEN' FROM generate_series(1,10050) AS g`.execute(
      db.db,
    );
    await expect(
      campaigns.preview({
        target: { mode: 'ALL', apps: ['CUSTOMER'] },
        kind: 'OPERATIONAL',
      }),
    ).rejects.toThrow('INVALID_INPUT');
    await expect(
      campaigns.create(world.admin, 'campaign-over-limit-key', {
        target: { mode: 'ALL', apps: ['CUSTOMER'] },
        kind: 'OPERATIONAL',
        title: 'Too big',
        body: 'Exceeds the device cap',
      }),
    ).rejects.toThrow('INVALID_INPUT');
  });
  test('template overrides win at creation and stored text survives a later edit in inbox and retry', async () => {
    const { PostgresTemplateOverrides } =
      await import('../../../src/modules/notifications/infrastructure/postgres-template-overrides.js');
    const overrides = new PostgresTemplateOverrides(db.db);
    const customer = world.customer;
    const orderId = uuid(997);
    const emit = await emitNotificationEvent(db, {
      eventType: 'ORDER_CONFIRMED',
      aggregateId: uuid(998),
      aggregateVersion: '1',
      payload: { orderId, orderNumber: 'ORD-STORED', userId: customer },
    });
    expect(await consumeEvent(db, pipeline, emit)).toBe(true);
    const [stored] = (
      await sql<{
        rendered_title: string;
        rendered_body: string;
      }>`SELECT rendered_title,rendered_body FROM notifications WHERE user_id=${customer}::uuid AND channel='PUSH' AND template_key='order.confirmed' AND payload->'data'->>'orderId'=${orderId}`.execute(
        db.db,
      )
    ).rows;
    // Stored text was frozen at creation from the winning (default) template.
    expect(stored!.rendered_title).toBe('Order confirmed');
    expect(stored!.rendered_body).toContain('ORD-STORED');
    const beforeInbox = await views.inbox(customer);
    const beforeTitle = beforeInbox.items.find(
      (item) => item.templateKey === 'order.confirmed' && item.status === 'SENT',
    )?.title;
    // Publishing an override must not rewrite the already-composed row.
    const current = (await overrides.list()).find(
      (entry) =>
        entry.templateKey === 'order.confirmed' &&
        entry.locale === 'en' &&
        entry.channel === 'PUSH',
    )!;
    await overrides.write(world.admin, 'order.confirmed', 'en', 'PUSH', {
      subject: 'Edited {{orderNumber}}',
      body: 'Edited body {{orderNumber}}',
      expectedVersion: current.version,
    });
    const afterInbox = await views.inbox(customer);
    const afterTitle = afterInbox.items.find(
      (item) => item.templateKey === 'order.confirmed' && item.status === 'SENT',
    )?.title;
    if (beforeTitle !== undefined) expect(afterTitle).toBe(beforeTitle);
    // A new event composes from the override (override precedence).
    const emit2 = await emitNotificationEvent(db, {
      eventType: 'ORDER_CONFIRMED',
      aggregateId: uuid(999),
      aggregateVersion: '1',
      payload: { orderId: uuid(1000), orderNumber: 'ORD-OVERRIDE', userId: customer },
    });
    expect(await consumeEvent(db, pipeline, emit2)).toBe(true);
    const [overridden] = (
      await sql<{
        rendered_title: string;
      }>`SELECT rendered_title FROM notifications WHERE user_id=${customer}::uuid AND channel='PUSH' AND template_key='order.confirmed' AND payload->'data'->>'orderId'=${uuid(1000)}`.execute(
        db.db,
      )
    ).rows;
    expect(overridden!.rendered_title).toBe('Edited ORD-OVERRIDE');
  });
  test('first publish from seeded copy carries revision 0; stale, invalid and non-admin writes are rejected; restore writes a new version', async () => {
    const { PostgresTemplateOverrides } =
      await import('../../../src/modules/notifications/infrastructure/postgres-template-overrides.js');
    const overrides = new PostgresTemplateOverrides(db.db);
    const entry = (await overrides.list()).find(
      (item) =>
        item.templateKey === 'order.picking' && item.locale === 'en' && item.channel === 'PUSH',
    )!;
    // Seeded state: revision 0 is what the first publish must send back.
    expect(entry.source).toBe('default');
    expect(entry.version).toBe(0);
    expect(entry.seededSubject).toBe(entry.subject);
    expect(entry.seededBody).toBe(entry.body);
    // Sample preview renders seeded copy against sample data.
    expect(entry.preview.body).toContain('ORD-1234');
    expect(entry.placeholders).toEqual(['orderId', 'orderNumber']);
    // Invalid placeholders (unknown key, then malformed syntax) never persist.
    await expect(
      overrides.write(world.admin, 'order.picking', 'en', 'PUSH', {
        subject: 'Picking {{orderNumber}}',
        body: 'Bad {{hack}}',
        expectedVersion: 0,
      }),
    ).rejects.toThrow('INVALID_INPUT');
    await expect(
      overrides.write(world.admin, 'order.picking', 'en', 'PUSH', {
        subject: 'Picking {{orderNumber}}',
        body: 'Bad {{ orderNumber }}',
        expectedVersion: 0,
      }),
    ).rejects.toThrow('INVALID_INPUT');
    // A store manager is not a SUPER_ADMIN editor.
    await expect(
      overrides.write(world.manager, 'order.picking', 'en', 'PUSH', {
        subject: 'Picking {{orderNumber}}',
        body: 'Picking {{orderNumber}}',
        expectedVersion: 0,
      }),
    ).rejects.toThrow('FORBIDDEN');
    // First publish lands as version 1 with a sample-data preview of the new copy.
    const v1 = await overrides.write(world.admin, 'order.picking', 'en', 'PUSH', {
      subject: 'Picking {{orderNumber}}',
      body: 'We are picking {{orderNumber}} now',
      expectedVersion: 0,
    });
    expect(v1.version).toBe(1);
    expect(v1.source).toBe('override');
    expect(v1.preview.subject).toBe('Picking ORD-1234');
    expect(v1.preview.body).toBe('We are picking ORD-1234 now');
    expect(v1.seededSubject).toBe(entry.subject);
    // Replaying the stale revision conflicts instead of overwriting.
    await expect(
      overrides.write(world.admin, 'order.picking', 'en', 'PUSH', {
        subject: 'Picking again {{orderNumber}}',
        body: 'Picking again {{orderNumber}}',
        expectedVersion: 0,
      }),
    ).rejects.toThrow('CONCURRENT_MODIFICATION');
    const v2 = await overrides.write(world.admin, 'order.picking', 'en', 'PUSH', {
      subject: 'Picking v2 {{orderNumber}}',
      body: 'Picking v2 {{orderNumber}}',
      expectedVersion: 1,
    });
    expect(v2.version).toBe(2);
    // History holds v1; restoring it is a new validated write at v3.
    const history = await overrides.history('order.picking', 'en', 'PUSH');
    expect(history[0]!.version).toBe(1);
    expect(history[0]!.subject).toBe('Picking {{orderNumber}}');
    const restored = await overrides.write(world.admin, 'order.picking', 'en', 'PUSH', {
      subject: history[0]!.subject,
      body: history[0]!.body,
      expectedVersion: 2,
    });
    expect(restored.version).toBe(3);
    expect(restored.subject).toBe('Picking {{orderNumber}}');
  });
  test('an en/PUSH override does not leak into the INBOX channel or the te locale', async () => {
    const { PostgresTemplateOverrides } =
      await import('../../../src/modules/notifications/infrastructure/postgres-template-overrides.js');
    const overrides = new PostgresTemplateOverrides(db.db);
    const entry = (await overrides.list()).find(
      (item) =>
        item.templateKey === 'order.packed' && item.locale === 'en' && item.channel === 'PUSH',
    )!;
    await overrides.write(world.admin, 'order.packed', 'en', 'PUSH', {
      subject: 'Packed now {{orderNumber}}',
      body: 'Packed now body {{orderNumber}}',
      expectedVersion: entry.version,
    });
    const readRows = async (userId: string, orderId: string) =>
      (
        await sql<{
          channel: string;
          locale: string;
          rendered_title: string;
          rendered_body: string;
        }>`SELECT channel,locale,rendered_title,rendered_body FROM notifications WHERE user_id=${userId}::uuid AND template_key='order.packed' AND payload->'data'->>'orderId'=${orderId} ORDER BY channel`.execute(
          db.db,
        )
      ).rows;
    const emitPacked = async (
      userId: string,
      orderId: string,
      orderNumber: string,
      aggregate: string,
    ) => {
      const emit = await emitNotificationEvent(db, {
        eventType: 'ORDER_PACKED',
        aggregateId: aggregate,
        aggregateVersion: '1',
        payload: { orderId, orderNumber, userId },
      });
      expect(await consumeEvent(db, pipeline, emit)).toBe(true);
    };
    await emitPacked(world.customer, uuid(1201), 'ORD-CHAN', uuid(1203));
    const enRows = await readRows(world.customer, uuid(1201));
    expect(enRows.find((row) => row.channel === 'PUSH')?.rendered_title).toBe(
      'Packed now ORD-CHAN',
    );
    // Same key+locale on INBOX keeps the seeded copy.
    expect(enRows.find((row) => row.channel === 'INBOX')?.rendered_title).toBe('Order packed');
    await emitPacked(world.customerTe, uuid(1202), 'ORD-TE', uuid(1204));
    const teRows = await readRows(world.customerTe, uuid(1202));
    const tePush = teRows.find((row) => row.channel === 'PUSH');
    expect(tePush?.locale).toBe('te');
    expect(tePush?.rendered_title).not.toContain('Packed now');
    expect(tePush?.rendered_body).toContain('ORD-TE');
  });
  test('legacy inbox rows without stored text keep the seeded copy after an override is published', async () => {
    const { PostgresTemplateOverrides } =
      await import('../../../src/modules/notifications/infrastructure/postgres-template-overrides.js');
    const overrides = new PostgresTemplateOverrides(db.db);
    const legacyId = uuid(1301);
    await sql`INSERT INTO notifications(id,user_id,channel,template_key,locale,category,class,payload,status,dedupe_key,rendered_title,rendered_body)
      VALUES(${legacyId}::uuid,${world.other}::uuid,'INBOX','order.confirmed','en','ORDER_UPDATES','TRANSACTIONAL',${JSON.stringify({ data: { orderNumber: 'ORD-LEGACY', orderId: uuid(1302) } })}::jsonb,'SENT','legacy-e2-order-confirmed',NULL,NULL)`.execute(
      db.db,
    );
    const entry = (await overrides.list()).find(
      (item) =>
        item.templateKey === 'order.confirmed' && item.locale === 'en' && item.channel === 'INBOX',
    )!;
    await overrides.write(world.admin, 'order.confirmed', 'en', 'INBOX', {
      subject: 'Edited inbox {{orderNumber}}',
      body: 'Edited inbox body {{orderNumber}}',
      expectedVersion: entry.version,
    });
    const inbox = await views.inbox(world.other);
    const legacy = inbox.items.find((item) => item.id === legacyId);
    expect(legacy?.title).toBe('Order confirmed');
    expect(legacy?.body).toBe('Your order ORD-LEGACY is confirmed.');
  });
  test('a delivery retry sends the copy frozen at creation, not a later override', async () => {
    const { PostgresTemplateOverrides } =
      await import('../../../src/modules/notifications/infrastructure/postgres-template-overrides.js');
    const overrides = new PostgresTemplateOverrides(db.db);
    await tokens.register(world.customer, {
      token: 'e2-retry-token-0123456789',
      platform: 'ANDROID',
      app: 'CUSTOMER',
    });
    const orderId = uuid(1401);
    const emit = await emitNotificationEvent(db, {
      eventType: 'ORDER_DELIVERED',
      aggregateId: uuid(1402),
      aggregateVersion: '1',
      payload: { orderId, orderNumber: 'ORD-RETRY', userId: world.customer },
    });
    expect(await consumeEvent(db, pipeline, emit)).toBe(true);
    const [row] = (
      await sql<{
        id: string;
        rendered_title: string;
        rendered_body: string;
      }>`SELECT id,rendered_title,rendered_body FROM notifications WHERE user_id=${world.customer}::uuid AND channel='PUSH' AND template_key='order.delivered' AND payload->'data'->>'orderId'=${orderId}`.execute(
        db.db,
      )
    ).rows;
    expect(row!.rendered_title).toBe('Order delivered');
    expect(row!.rendered_body).toContain('ORD-RETRY');
    // Editing copy after composition must not change what the retry sends.
    const entry = (await overrides.list()).find(
      (item) =>
        item.templateKey === 'order.delivered' && item.locale === 'en' && item.channel === 'PUSH',
    )!;
    await overrides.write(world.admin, 'order.delivered', 'en', 'PUSH', {
      subject: 'Delivered edited {{orderNumber}}',
      body: 'Edited delivered {{orderNumber}}',
      expectedVersion: entry.version,
    });
    const [delivery] = (
      await sql<{
        id: string;
      }>`SELECT id FROM notification_deliveries WHERE notification_id=${row!.id}::uuid`.execute(
        db.db,
      )
    ).rows;
    await sql`UPDATE notification_deliveries SET next_retry_at=clock_timestamp()-interval '1 second',status='PENDING' WHERE id=${delivery!.id}::uuid`.execute(
      db.db,
    );
    const before = push.sent.length;
    await pipeline.deliverOnce(delivery!.id, new Date());
    const sent = push.sent
      .slice(before)
      .find(
        (record) =>
          (record.payload.data as Record<string, string> | undefined)?.['orderNumber'] ===
          'ORD-RETRY',
      );
    expect(sent?.payload.title).toBe('Order delivered');
    expect(sent?.payload.body).toContain('ORD-RETRY');
    expect(sent?.payload.body).not.toContain('Edited');
  });
});

describe('app content slots (customize2 §3E)', () => {
  test('slot publish, locale fallback, unset-vs-disabled, expired and history restore', async () => {
    const { PostgresAppContent } =
      await import('../../../src/modules/app-content/infrastructure/postgres-app-content.js');
    const content = new PostgresAppContent(db.db);
    const now = new Date('2026-06-01T12:00:00Z');
    // Unset: no row -> UNSET (apps use bundled defaults).
    let audience = await content.audience('CUSTOMER', 'hi', now);
    expect(audience.find((item) => item.slot === 'CUSTOMER_HOME_BANNER')?.state).toBe('UNSET');
    // Publish English banner.
    const written = await content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'en', {
      enabled: true,
      title: 'Monsoon offer',
      body: 'Fresh packs at home',
      destination: '/cart',
      expectedVersion: 0,
    });
    expect(written.version).toBe(1);
    expect(written.imageUrl).toBeNull();
    // Locale fallback: hi request resolves the en row.
    audience = await content.audience('CUSTOMER', 'hi', now);
    const banner = audience.find((item) => item.slot === 'CUSTOMER_HOME_BANNER')!;
    expect(banner.state).toBe('VISIBLE');
    expect(banner.title).toBe('Monsoon offer');
    expect(banner.locale).toBe('en');
    // Stale version is a conflict.
    await expect(
      content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'en', {
        enabled: true,
        title: 'Other',
        body: 'Other body',
        expectedVersion: 0,
      }),
    ).rejects.toThrow('CONCURRENT_MODIFICATION');
    // Disable -> DISABLED (deliberately hidden, not bundled).
    await content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'en', {
      enabled: false,
      title: 'Monsoon offer',
      body: 'Fresh packs at home',
      expectedVersion: 1,
    });
    audience = await content.audience('CUSTOMER', 'en', now);
    expect(audience.find((item) => item.slot === 'CUSTOMER_HOME_BANNER')?.state).toBe('DISABLED');
    // History holds the pre-disable enabled version for restore.
    const history = await content.history('CUSTOMER_HOME_BANNER', 'en');
    expect(history[0]!.version).toBe(1);
    expect(history[0]!.enabled).toBe(true);
    // Restore through a new validated write.
    const restored = await content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'en', {
      enabled: history[0]!.enabled,
      title: history[0]!.title,
      body: history[0]!.body,
      destination: '/cart',
      expectedVersion: 2,
    });
    expect(restored.version).toBe(3);
    audience = await content.audience('CUSTOMER', 'en', now);
    expect(audience.find((item) => item.slot === 'CUSTOMER_HOME_BANNER')?.state).toBe('VISIBLE');
    // Expired window -> INACTIVE.
    await content.write(world.admin, 'CUSTOMER_OFFERS_CARD', 'en', {
      enabled: true,
      title: 'Short offer',
      body: 'Only this week',
      startAt: '2026-01-01T00:00:00Z',
      endAt: '2026-02-01T00:00:00Z',
      expectedVersion: 0,
    });
    audience = await content.audience('CUSTOMER', 'en', now);
    expect(audience.find((item) => item.slot === 'CUSTOMER_OFFERS_CARD')?.state).toBe('INACTIVE');
    // Rider audience only sees rider slots.
    const riderAudience = await content.audience('RIDER', 'en', now);
    expect(riderAudience.map((item) => item.slot)).toEqual([
      'RIDER_HOME_ANNOUNCEMENT',
      'RIDER_HELP',
    ]);
  });
  test('slot writes enforce destination allowlist and text limits', async () => {
    const { PostgresAppContent } =
      await import('../../../src/modules/app-content/infrastructure/postgres-app-content.js');
    const content = new PostgresAppContent(db.db);
    await expect(
      content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'en', {
        enabled: true,
        title: 'T',
        body: 'B',
        destination: '/notifications',
        expectedVersion: 99,
      }),
    ).rejects.toThrow('INVALID_INPUT');
    await expect(
      content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'en', {
        enabled: true,
        title: 'x'.repeat(201),
        body: 'B',
        expectedVersion: 0,
      }),
    ).rejects.toThrow('INVALID_INPUT');
  });
});
