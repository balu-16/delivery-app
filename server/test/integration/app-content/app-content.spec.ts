import { resolve } from 'node:path';
import { runner } from 'node-pg-migrate';
import type { DatabaseHandle } from '../../../src/platform/database/database.js';
import { createDatabase } from '../../../src/platform/database/database.js';
import { PostgresAppContent } from '../../../src/modules/app-content/infrastructure/postgres-app-content.js';
import {
  APP_CONTENT_SLOTS,
  slotsFor,
  type AppContentAudience,
  type AppContentSlot,
} from '../../../src/modules/app-content/contracts/app-content.js';
import {
  seedNotificationsWorld,
  type NotificationsWorld,
} from '../../helpers/notifications-fixture.js';
import { startTestServices, type TestServices } from '../../helpers/services.js';

let services: TestServices,
  db: DatabaseHandle,
  world: NotificationsWorld,
  content: PostgresAppContent;

const NOW = new Date('2026-06-01T12:00:00Z');
const DESTINATIONS: Record<AppContentSlot, string> = {
  CUSTOMER_HOME_BANNER: '/cart',
  CUSTOMER_OFFERS_CARD: '/products',
  RIDER_HOME_ANNOUNCEMENT: '/support',
  CUSTOMER_HELP: '/support',
  RIDER_HELP: '/notifications',
};

function audienceOf(slot: AppContentSlot): AppContentAudience {
  return slotsFor('CUSTOMER').includes(slot) ? 'CUSTOMER' : 'RIDER';
}

async function stateOf(slot: AppContentSlot, locale = 'en', now: Date = NOW) {
  const items = await content.audience(audienceOf(slot), locale, now);
  return items.find((item) => item.slot === slot);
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
  content = new PostgresAppContent(db.db);
}, 120_000);

afterAll(async () => {
  await db.close();
  await services.stop();
}, 60_000);

describe('app content slots (customize2 §3E, §5 notifications/content row)', () => {
  test.each(APP_CONTENT_SLOTS)(
    '%s: publish, disable, restore from history, expire',
    async (slot) => {
      // Unset slots are distinguishable so apps use bundled defaults.
      expect((await stateOf(slot))?.state).toBe('UNSET');

      const published = await content.write(world.admin, slot, 'en', {
        enabled: true,
        title: `${slot} title`,
        body: `${slot} body`,
        destination: DESTINATIONS[slot],
        expectedVersion: 0,
      });
      expect(published.version).toBe(1);
      const visible = await stateOf(slot);
      expect(visible?.state).toBe('VISIBLE');
      expect(visible?.title).toBe(`${slot} title`);
      expect(visible?.destination).toBe(DESTINATIONS[slot]);

      // Deliberately disabled: hidden, and not confused with unset.
      await content.write(world.admin, slot, 'en', {
        enabled: false,
        title: `${slot} title`,
        body: `${slot} body`,
        expectedVersion: 1,
      });
      expect((await stateOf(slot))?.state).toBe('DISABLED');

      // Restore the pre-disable version from history via a new validated write.
      const history = await content.history(slot, 'en');
      expect(history[0]).toMatchObject({ version: 1, enabled: true });
      const restored = await content.write(world.admin, slot, 'en', {
        enabled: history[0]!.enabled,
        title: history[0]!.title,
        body: history[0]!.body,
        destination: DESTINATIONS[slot],
        expectedVersion: 2,
      });
      expect(restored.version).toBe(3);
      expect((await stateOf(slot))?.state).toBe('VISIBLE');

      // Expired publication window (server time): inactive, not visible.
      await content.write(world.admin, slot, 'en', {
        enabled: true,
        title: `${slot} title`,
        body: `${slot} body`,
        startAt: '2026-01-01T00:00:00Z',
        endAt: '2026-02-01T00:00:00Z',
        expectedVersion: 3,
      });
      expect((await stateOf(slot))?.state).toBe('INACTIVE');
      // The same row was visible inside its window.
      expect((await stateOf(slot, 'en', new Date('2026-01-15T12:00:00Z')))?.state).toBe('VISIBLE');
    },
  );

  test('locale fallback: an untranslated slot resolves default English', async () => {
    // Re-publish RIDER_HELP English without a window (lifecycle above expired it).
    await content.write(world.admin, 'RIDER_HELP', 'en', {
      enabled: true,
      title: 'RIDER_HELP title',
      body: 'RIDER_HELP body',
      expectedVersion: 4,
    });
    // RIDER_HELP has only the English row; a hi request falls back to it.
    const hi = await stateOf('RIDER_HELP', 'hi');
    expect(hi?.state).toBe('VISIBLE');
    expect(hi?.locale).toBe('en');
    expect(hi?.title).toBe('RIDER_HELP title');
  });

  test('audience reads evaluate windows on server time when no instant is injected', async () => {
    await content.write(world.admin, 'CUSTOMER_HOME_BANNER', 'hi', {
      enabled: true,
      title: 'Hindi banner',
      body: 'Hindi body',
      startAt: '2000-01-01T00:00:00Z',
      endAt: '2000-02-01T00:00:00Z',
      expectedVersion: 0,
    });
    // No injected now: the database clock is long past the 2000 window.
    const items = await content.audience('CUSTOMER', 'hi');
    expect(items.find((item) => item.slot === 'CUSTOMER_HOME_BANNER')?.state).toBe('INACTIVE');
  });
});
