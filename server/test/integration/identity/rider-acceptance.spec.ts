import { resolve } from 'node:path';
import { runner } from 'node-pg-migrate';
import { sql } from 'kysely';
import { uuidV7 } from '../../../src/common/ids/ids.js';
import { createDatabase, type DatabaseHandle } from '../../../src/platform/database/database.js';
import { ConfigService } from '../../../src/modules/app-config/infrastructure/config-service.js';
import { DispatchSettings } from '../../../src/modules/dispatch/infrastructure/settings.js';
import { PostgresDeliveryTasks } from '../../../src/modules/dispatch/infrastructure/postgres-delivery-tasks.js';
import { DatabaseIdentityAccess } from '../../../src/modules/identity/infrastructure/identity-access.js';
import { IdentityService } from '../../../src/modules/identity/infrastructure/identity-service.js';
import { PostgresRiderApplications } from '../../../src/modules/identity/infrastructure/rider-applications.js';
import { RiderOnboarding } from '../../../src/modules/identity/infrastructure/rider-onboarding.js';
import { RiderProfileService } from '../../../src/modules/identity/infrastructure/rider-profile.js';
import type { HandoverCodes } from '../../../src/modules/picking/contracts/packing.js';
import { BroadcastRecorder, fakeConfig } from '../../helpers/dispatch-fixture.js';
import { startTestServices, type TestServices } from '../../helpers/services.js';

/**
 * C3 acceptance harness (customize2.md §C + §5 rider row):
 * - two applications completed independently, one by admin only, one by its
 *   assigned manager only, with cross-store denial in between;
 * - reject-and-replace: the rider sees the decision + reason, a replacement
 *   upload supersedes the rejected version, and approval restores eligibility;
 * - pickup eligibility (dispatch capacity gate + rider audience authorize)
 *   only once the application is APPROVED.
 */

let services: TestServices;
let db: DatabaseHandle;
beforeAll(async () => {
  services = await startTestServices();
  await runner({
    databaseUrl: services.databaseUrl,
    dir: resolve('db/migrations'),
    direction: 'up',
    migrationsTable: 'pgmigrations',
  });
  db = createDatabase(services.databaseUrl);
}, 120_000);
afterAll(async () => {
  await db?.close();
  await services?.stop();
}, 120_000);

const DOC_TYPES = ['licence', 'vehicle_rc', 'id_proof', 'bank_proof'];
const ADMIN_SCOPE = { role: 'SUPER_ADMIN' } as const;
const MANAGER_SCOPE = { role: 'STORE_MANAGER' } as const;

const unusedHandoverCodes: HandoverCodes = {
  issue: async () => ({ state: 'PENDING' as const }),
  presentCode: async () => {
    throw new Error('NOT_USED_BY_CAPACITY_GATE');
  },
  verify: async () => {
    throw new Error('NOT_USED_BY_CAPACITY_GATE');
  },
};

async function seedPeople() {
  const admin = uuidV7(),
    manager = uuidV7(),
    otherManager = uuidV7(),
    entity = uuidV7(),
    city = uuidV7(),
    store = uuidV7(),
    otherStore = uuidV7();
  await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES
    (${admin}::uuid,'WORKFORCE',${admin},${`${admin}@example.test`},'Acceptance Admin'),
    (${manager}::uuid,'WORKFORCE',${manager},${`${manager}@example.test`},'Acceptance Manager'),
    (${otherManager}::uuid,'WORKFORCE',${otherManager},${`${otherManager}@example.test`},'Acceptance Other Manager')`.execute(
    db.db,
  );
  await sql`INSERT INTO user_roles(user_id,role) VALUES
    (${admin}::uuid,'SUPER_ADMIN'),(${manager}::uuid,'STORE_MANAGER'),(${otherManager}::uuid,'STORE_MANAGER')`.execute(
    db.db,
  );
  await sql`INSERT INTO legal_entities(id,name) VALUES(${entity}::uuid,'Acceptance entity')`.execute(
    db.db,
  );
  await sql`INSERT INTO cities(id,name,bounds) VALUES(${city}::uuid,'Acceptance city',ST_GeomFromText('POLYGON((0 0,1 0,1 1,0 1,0 0))',4326))`.execute(
    db.db,
  );
  await sql`INSERT INTO stores(id,legal_entity_id,city_id,name,location,status,hourly_capacity) VALUES
    (${store}::uuid,${entity}::uuid,${city}::uuid,'Acceptance store',ST_GeogFromText('POINT(0.5 0.5)'),'ONLINE',100),
    (${otherStore}::uuid,${entity}::uuid,${city}::uuid,'Acceptance other store',ST_GeogFromText('POINT(0.5 0.5)'),'ONLINE',100)`.execute(
    db.db,
  );
  await sql`INSERT INTO store_staff(user_id,store_id,role) VALUES
    (${manager}::uuid,${store}::uuid,'STORE_MANAGER'),(${otherManager}::uuid,${otherStore}::uuid,'STORE_MANAGER')`.execute(
    db.db,
  );
  return { admin, manager, otherManager, store, otherStore };
}

async function bootstrapUnderReview(sub: string, store: string) {
  const identity = {
    pool: 'WORKFORCE' as const,
    tokenUse: 'id' as const,
    sub,
    email: `${sub}@example.test`,
    name: 'Acceptance rider',
    emailVerified: true,
    groups: [],
    expiresAt: 9999999999,
  };
  await sql`INSERT INTO local_identity_directory(pool,username,sub,email,name,email_verified)
    VALUES('WORKFORCE',${sub},${sub},${identity.email},'Acceptance rider',true)`.execute(db.db);
  const config = new ConfigService(db.db);
  const applications = new PostgresRiderApplications(db.db, config);
  const { userId: rider } = await applications.bootstrap(identity);
  const onboarding = new RiderOnboarding(
    db.db,
    {
      createTarget: async () => ({ mediaId: '', url: '', fields: {}, expiresAt: '' }),
      async prepareOwnedUpload() {
        return { commit: async () => undefined, release: async () => undefined };
      },
      assertOwnedRegistered: async () => undefined,
      signedRead: async () => 'https://signed.test/rider-doc/read',
    },
    config,
  );
  await new RiderProfileService(db.db, config).profile(rider, 'bike', 'KA01ABC');
  for (const type of DOC_TYPES) await onboarding.registerDocument(rider, type, uuidV7());
  await applications.selectStore(rider, store);
  expect((await applications.get(rider)).status).toBe('UNDER_REVIEW');
  return { rider, sub, applications, onboarding };
}

function riderAccess(sub: string) {
  return {
    pool: 'WORKFORCE' as const,
    tokenUse: 'access' as const,
    sub,
    email: `${sub}@example.test`,
    name: 'Acceptance rider',
    emailVerified: true,
    groups: ['RIDER'],
    expiresAt: 9999999999,
  };
}

async function outboxCount(riderId: string, eventType: string): Promise<number> {
  const rows = await sql<{ count: string }>`
    SELECT count(*)::text AS count FROM outbox_events
    WHERE event_type=${eventType} AND payload->>'riderId'=${riderId}`.execute(db.db);
  return Number(rows.rows[0]?.count ?? '0');
}

async function auditCount(action: string, subjectIds: string[]): Promise<number> {
  const rows = await sql<{ count: string }>`
    SELECT count(*)::text AS count FROM audit_log
    WHERE action=${action} AND subject_id = ANY(${subjectIds}::text[])`.execute(db.db);
  return Number(rows.rows[0]?.count ?? '0');
}

/** Make every non-approval pickup precondition pass, so the capacity gate
 *  can only fail on the approval check itself. */
async function setPickupReady(riderId: string): Promise<void> {
  await sql`INSERT INTO rider_status(rider_id,online,last_location_at)
    VALUES(${riderId}::uuid,true,clock_timestamp())
    ON CONFLICT (rider_id) DO UPDATE
      SET online=true,on_break=false,active_tasks=0,last_location_at=clock_timestamp()`.execute(
    db.db,
  );
}

function deliveryTasks() {
  return new PostgresDeliveryTasks(
    db.db,
    new DispatchSettings(fakeConfig()),
    new BroadcastRecorder(),
    unusedHandoverCodes,
  );
}

async function pickupCapacity(riderId: string): Promise<void> {
  const tasks = deliveryTasks();
  // assertRiderCapacity runs inside the caller's transaction at its call
  // sites; a throwaway transaction here exercises the same gate.
  await db.db.transaction().execute(async (tx) => {
    await tasks.assertRiderCapacity(tx, riderId, {
      id: uuidV7(),
      payment_method: 'GATEWAY',
      amount_due_paise: '1000',
      status: 'CONFIRMED',
      on_hold: false,
    });
  });
}

test('two applications complete independently: admin-only and assigned-manager-only', async () => {
  const { admin, manager, otherManager, store, otherStore } = await seedPeople();
  const first = await bootstrapUnderReview(uuidV7(), store);
  const second = await bootstrapUnderReview(uuidV7(), otherStore);
  const byType = async (entry: typeof first, type: string) =>
    (await entry.applications.get(entry.rider)).documents.find((doc) => doc.type === type)!;

  // Admin approves three of the first application's documents; it stays in review.
  for (const type of ['licence', 'vehicle_rc', 'id_proof'])
    await first.onboarding.review(admin, (await byType(first, type)).id, true, '', ADMIN_SCOPE);
  expect((await first.applications.get(first.rider)).status).toBe('UNDER_REVIEW');

  // The store-A manager cannot touch the store-B application at all.
  await expect(
    second.onboarding.review(
      manager,
      (await byType(second, 'licence')).id,
      true,
      '',
      MANAGER_SCOPE,
    ),
  ).rejects.toThrow('FORBIDDEN');
  expect((await second.applications.get(second.rider)).status).toBe('UNDER_REVIEW');
  expect(
    (await second.applications.get(second.rider)).documents.find((d) => d.type === 'licence')
      ?.status,
  ).toBe('PENDING');
  // A denied decision writes no audit row.
  expect(await auditCount('RIDER_DOCUMENT_REVIEWED', [(await byType(second, 'licence')).id])).toBe(
    0,
  );

  // The store-B manager approves three documents; still not approved, first untouched.
  for (const type of ['licence', 'vehicle_rc', 'id_proof'])
    await second.onboarding.review(
      otherManager,
      (await byType(second, type)).id,
      true,
      '',
      MANAGER_SCOPE,
    );
  expect((await second.applications.get(second.rider)).status).toBe('UNDER_REVIEW');
  expect((await first.applications.get(first.rider)).status).toBe('UNDER_REVIEW');

  // Admin alone finishes the first application; the second is unaffected.
  await first.onboarding.review(
    admin,
    (await byType(first, 'bank_proof')).id,
    true,
    '',
    ADMIN_SCOPE,
  );
  expect((await first.applications.get(first.rider)).status).toBe('APPROVED');
  expect((await second.applications.get(second.rider)).status).toBe('UNDER_REVIEW');

  // Its assigned manager alone finishes the second application.
  await second.onboarding.review(
    otherManager,
    (await byType(second, 'bank_proof')).id,
    true,
    '',
    MANAGER_SCOPE,
  );
  expect((await second.applications.get(second.rider)).status).toBe('APPROVED');

  // Rider-facing reads show the decision for both, with the reviewed checklist.
  for (const entry of [first, second]) {
    const view = await entry.applications.get(entry.rider);
    expect(view.status).toBe('APPROVED');
    expect(view.requiredDocuments).toEqual(DOC_TYPES);
    expect(view.documents.every((doc) => doc.status === 'APPROVED')).toBe(true);
    expect(await outboxCount(entry.rider, 'rider.document.approved')).toBe(4);
    expect(await outboxCount(entry.rider, 'rider.document.rejected')).toBe(0);
    expect(
      await auditCount(
        'RIDER_DOCUMENT_REVIEWED',
        view.documents.map((doc) => doc.id),
      ),
    ).toBe(4);
  }
});

test('reject-and-replace: rider sees the reason, replacement supersedes, eligibility returns only on approval', async () => {
  const { manager, store } = await seedPeople();
  const entry = await bootstrapUnderReview(uuidV7(), store);
  const { rider, sub, applications, onboarding } = entry;
  const service = new IdentityService(db.db, new DatabaseIdentityAccess(db.db));
  const byType = async (type: string) =>
    (await applications.get(rider)).documents.find((doc) => doc.type === type)!;

  // Not pickup-eligible while under review, even when online with fresh location.
  await setPickupReady(rider);
  await expect(pickupCapacity(rider)).rejects.toThrow('RIDER_NOT_APPROVED');
  await expect(service.authorize(riderAccess(sub), 'rider')).rejects.toThrow('RIDER_NOT_APPROVED');

  // Manager approves one document, rejects another with a reason.
  await onboarding.review(manager, (await byType('licence')).id, true, '', MANAGER_SCOPE);
  const rejectedDoc = await byType('vehicle_rc');
  await onboarding.review(manager, rejectedDoc.id, false, 'Blurry RC photo', MANAGER_SCOPE);

  // The rider app reads the decision: REJECTED status and the reason on the document.
  const rejectedView = await applications.get(rider);
  expect(rejectedView.status).toBe('REJECTED');
  expect(rejectedView.documents.find((doc) => doc.type === 'vehicle_rc')).toMatchObject({
    id: rejectedDoc.id,
    status: 'REJECTED',
    reason: 'Blurry RC photo',
  });
  expect(await outboxCount(rider, 'rider.document.rejected')).toBe(1);
  const rejectedEvent = await sql<{ reason: string }>`
    SELECT payload->>'reason' AS reason FROM outbox_events
    WHERE event_type='rider.document.rejected' AND payload->>'riderId'=${rider}`.execute(db.db);
  expect(rejectedEvent.rows[0]?.reason).toBe('Blurry RC photo');

  // Still not eligible after rejection.
  await setPickupReady(rider);
  await expect(pickupCapacity(rider)).rejects.toThrow('RIDER_NOT_APPROVED');
  await expect(service.authorize(riderAccess(sub), 'rider')).rejects.toThrow('RIDER_NOT_APPROVED');

  // A stale decision on the rejected document conflicts while REJECTED.
  await expect(onboarding.review(manager, rejectedDoc.id, true, '', MANAGER_SCOPE)).rejects.toThrow(
    'DOCUMENT_STATE_INVALID',
  );

  // The rider replaces the document; the new version supersedes the rejected one.
  await onboarding.registerDocument(rider, 'vehicle_rc', uuidV7());
  const resubmitted = await applications.get(rider);
  expect(resubmitted.status).toBe('UNDER_REVIEW');
  const replacement = resubmitted.documents.find((doc) => doc.type === 'vehicle_rc')!;
  expect(replacement.id).not.toBe(rejectedDoc.id);
  expect(replacement).toMatchObject({ status: 'PENDING', reason: null });
  // The previously approved document keeps its decision.
  expect(resubmitted.documents.find((doc) => doc.type === 'licence')).toMatchObject({
    status: 'APPROVED',
  });

  // The superseded rejected version can no longer be decided.
  await expect(onboarding.review(manager, rejectedDoc.id, true, '', MANAGER_SCOPE)).rejects.toThrow(
    'DOCUMENT_STATE_INVALID',
  );

  // Manager approves the replacement and the remaining documents.
  for (const type of ['vehicle_rc', 'id_proof', 'bank_proof'])
    await onboarding.review(manager, (await byType(type)).id, true, '', MANAGER_SCOPE);
  expect((await applications.get(rider)).status).toBe('APPROVED');
  expect(await outboxCount(rider, 'rider.document.approved')).toBe(4);
  expect(await outboxCount(rider, 'rider.document.rejected')).toBe(1);

  // Eligibility is restored only now that the application is approved.
  expect((await service.authorize(riderAccess(sub), 'rider')).userId).toBe(rider);
  await setPickupReady(rider);
  await expect(pickupCapacity(rider)).resolves.toBeUndefined();
});
