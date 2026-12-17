/// <reference types="jest" />
import {
  confirmPermission,
  registerPermissionPresenter,
  unregisterPermissionPresenter,
} from '../src/permissions/permission-prompt';

const req = (title: string) => ({
  title,
  message: `${title} body`,
  allowLabel: 'Allow',
  declineLabel: 'Not now',
});

afterEach(() => {
  unregisterPermissionPresenter();
});

test('VX2: presenter result passes through (allow and decline)', async () => {
  registerPermissionPresenter(async request => request.title === 'Yes please');
  await expect(confirmPermission(req('Yes please'))).resolves.toBe(true);
  await expect(confirmPermission(req('No thanks'))).resolves.toBe(false);
});

test('VX2: concurrent requests resolve FIFO, presenter never overlaps', async () => {
  const order: string[] = [];
  let activeNow = 0;
  let maxActive = 0;
  registerPermissionPresenter(async request => {
    activeNow += 1;
    maxActive = Math.max(maxActive, activeNow);
    order.push(request.title);
    await Promise.resolve();
    activeNow -= 1;
    return request.title === 'First';
  });
  const first = confirmPermission(req('First'));
  const second = confirmPermission(req('Second'));
  await expect(first).resolves.toBe(true);
  await expect(second).resolves.toBe(false);
  expect(order).toEqual(['First', 'Second']);
  expect(maxActive).toBe(1);
});

test('VX2: unregister resolves queued AND active requests false (no hang)', async () => {
  let releaseFirst: ((value: boolean) => void) | undefined;
  registerPermissionPresenter(request =>
    request.title === 'First'
      ? new Promise<boolean>(resolve => { releaseFirst = resolve; })
      : Promise.resolve(true),
  );
  const first = confirmPermission(req('First'));
  const second = confirmPermission(req('Second'));
  unregisterPermissionPresenter();
  await expect(second).resolves.toBe(false);
  await expect(first).resolves.toBe(false);
  releaseFirst?.(true);
});

test('VX6b: stale pump completion does not clobber or wedge a newer presentation', async () => {
  let releaseFirst: ((value: boolean) => void) | undefined;
  registerPermissionPresenter(() => new Promise<boolean>(resolve => { releaseFirst = resolve; }));
  const first = confirmPermission(req('First'));
  unregisterPermissionPresenter();
  await expect(first).resolves.toBe(false);
  const presented: string[] = [];
  registerPermissionPresenter(async request => {
    presented.push(request.title);
    await Promise.resolve();
    return true;
  });
  const second = confirmPermission(req('Second'));
  releaseFirst?.(true);
  await expect(second).resolves.toBe(true);
  await expect(confirmPermission(req('Third'))).resolves.toBe(true);
  expect(presented).toEqual(['Second', 'Third']);
});

test('VX2: presenter throwing resolves false instead of rejecting', async () => {
  registerPermissionPresenter(async () => { throw new Error('host gone'); });
  await expect(confirmPermission(req('Any'))).resolves.toBe(false);
});
