import { resolve } from 'node:path';
import { runner } from 'node-pg-migrate';
import { sql } from 'kysely';
import { createDatabase, type DatabaseHandle } from '../../../src/platform/database/database.js';
import { uuidV7 } from '../../../src/common/ids/ids.js';
import { ConfigService } from '../../../src/modules/app-config/infrastructure/config-service.js';
import { startTestServices, type TestServices } from '../../helpers/services.js';

let services: TestServices, handle: DatabaseHandle, config: ConfigService;
const admin = uuidV7();
const otherAdmin = uuidV7();

beforeAll(async () => {
  services = await startTestServices();
  await runner({
    databaseUrl: services.databaseUrl,
    dir: resolve('db/migrations'),
    direction: 'up',
    migrationsTable: 'pgmigrations',
    log: () => undefined,
  });
  handle = createDatabase(services.databaseUrl);
  config = new ConfigService(handle.db);
  for (const [id, name] of [
    [admin, 'config admin'],
    [otherAdmin, 'second config admin'],
  ] as const) {
    await sql`INSERT INTO users(id,pool,cognito_sub,normalized_email,name) VALUES(${id}::uuid,'WORKFORCE',${id},${id + '@example.invalid'},${name})`.execute(
      handle.db,
    );
    await sql`INSERT INTO user_roles(user_id,role) VALUES(${id}::uuid,'SUPER_ADMIN')`.execute(
      handle.db,
    );
  }
});
afterAll(async () => {
  await handle?.close();
  await services?.stop();
});

async function historyCount(key: string): Promise<number> {
  const rows = await sql<{ count: string }>`
    SELECT count(*)::text AS count FROM config_history WHERE key=${key}`.execute(handle.db);
  return Number(rows.rows[0]!.count);
}

it('snapshot reports revision 0 for keys with no persisted row', async () => {
  const snapshot = await config.snapshot();
  expect(snapshot.configRevisions.locationRetentionDays).toBe('0');
  expect(snapshot.config.locationRetentionDays).toBe(30);
  expect(snapshot.configRevisions.minOrderPaise).toBe('0');
  expect(snapshot.flagRevisions.wallet_enabled).toBe('0');
  expect(snapshot.flags.wallet_enabled).toBe(false);
});

it('batch PATCH writes new values and versions, and audits before/after from the default', async () => {
  const updated = await config.updateBatch(admin, [
    { key: 'locationRetentionDays', value: 20, expectedVersion: '0' },
    { key: 'minOrderPaise', value: '1000', expectedVersion: '0' },
  ]);
  expect(updated).toEqual([
    { key: 'locationRetentionDays', value: 20, version: '1' },
    { key: 'minOrderPaise', value: '1000', version: '1' },
  ]);
  const audits = await sql<{ details: { before: unknown; after: unknown } }>`
    SELECT details FROM audit_log WHERE action='CONFIG_CHANGED' AND subject_id='locationRetentionDays'`.execute(
    handle.db,
  );
  expect(audits.rows).toEqual([{ details: { before: 30, after: 20 } }]);
  const history = await sql<{ old_value: unknown; new_value: unknown }>`
    SELECT old_value,new_value FROM config_history WHERE key='locationRetentionDays'`.execute(
    handle.db,
  );
  expect(history.rows).toEqual([{ old_value: 30, new_value: 20 }]);
});

it('a stale expectedVersion conflicts with no partial write and no new history', async () => {
  const historyBefore = await historyCount('locationRetentionDays');
  await expect(
    config.updateBatch(admin, [
      { key: 'locationRetentionDays', value: 99, expectedVersion: '0' },
      { key: 'maxOrderPaise', value: '123', expectedVersion: '0' },
    ]),
  ).rejects.toThrow('CONCURRENT_MODIFICATION');
  expect(await config.get('locationRetentionDays')).toBe(20);
  expect(await config.snapshot().then((s) => s.configRevisions.maxOrderPaise)).toBe('0');
  expect(await historyCount('locationRetentionDays')).toBe(historyBefore);
});

it('two admins editing the same field: the second stale save conflicts', async () => {
  const first = await config.snapshot();
  expect(first.configRevisions.locationRetentionDays).toBe('1');
  await config.updateBatch(otherAdmin, [
    { key: 'locationRetentionDays', value: 25, expectedVersion: '1' },
  ]);
  await expect(
    config.updateBatch(admin, [{ key: 'locationRetentionDays', value: 26, expectedVersion: '1' }]),
  ).rejects.toThrow('CONCURRENT_MODIFICATION');
  expect(await config.get('locationRetentionDays')).toBe(25);
});

it('combined-schema-invalid and duplicate batches write nothing', async () => {
  const historyBefore = await historyCount('minOrderPaise');
  await expect(
    config.updateBatch(admin, [{ key: 'minOrderPaise', value: '999999999', expectedVersion: '1' }]),
  ).rejects.toThrow();
  await expect(
    config.updateBatch(admin, [
      { key: 'etaMinMinutes', value: 90 },
      { key: 'etaMaxMinutes', value: 30 },
    ]),
  ).rejects.toThrow();
  await expect(
    config.updateBatch(admin, [
      { key: 'minOrderPaise', value: '2000' },
      { key: 'minOrderPaise', value: '3000' },
    ]),
  ).rejects.toThrow('DUPLICATE_CONFIG_KEY');
  expect(await config.get('minOrderPaise')).toBe('1000');
  expect(await historyCount('minOrderPaise')).toBe(historyBefore);
});

it('restore goes through a new validated write at a new revision', async () => {
  const restored = await config.updateBatch(admin, [
    { key: 'locationRetentionDays', value: 20, expectedVersion: '2' },
  ]);
  expect(restored).toEqual([{ key: 'locationRetentionDays', value: 20, version: '3' }]);
  const audits = await sql<{ details: { before: unknown; after: unknown } }>`
    SELECT details FROM audit_log WHERE action='CONFIG_CHANGED' AND subject_id='locationRetentionDays'`.execute(
    handle.db,
  );
  expect(audits.rows.map((row) => row.details)).toEqual(
    expect.arrayContaining([
      { before: 20, after: 25 },
      { before: 25, after: 20 },
    ]),
  );
  const snapshot = await config.snapshot();
  expect(snapshot.configRevisions.locationRetentionDays).toBe('3');
  expect(snapshot.config.locationRetentionDays).toBe(20);
});

it('single-key update and flag writes honour expectedVersion revisions', async () => {
  await config.update(admin, 'locationRetentionDays', 21, '3');
  await expect(config.update(admin, 'locationRetentionDays', 22, '3')).rejects.toThrow(
    'CONCURRENT_MODIFICATION',
  );
  await config.setFlag(admin, 'wallet_enabled', true, '0');
  let snapshot = await config.snapshot();
  expect(snapshot.flagRevisions.wallet_enabled).toBe('1');
  await expect(config.setFlag(admin, 'wallet_enabled', false, '0')).rejects.toThrow(
    'CONCURRENT_MODIFICATION',
  );
  await config.setFlag(admin, 'wallet_enabled', false, '1');
  snapshot = await config.snapshot();
  expect(snapshot.flagRevisions.wallet_enabled).toBe('2');
  expect(snapshot.flags.wallet_enabled).toBe(false);
});
