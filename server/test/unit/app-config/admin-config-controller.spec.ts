import { expect, test } from '@jest/globals';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminIdentityController } from '../../../src/surfaces/admin/identity/admin.controller.js';
import type { AdminConfig } from '../../../src/modules/app-config/contracts/config.js';
import type { Principal } from '../../../src/modules/identity/contracts/identity.js';

const admin = { userId: '01800000-0000-7000-8000-0000000000aa' } as Principal;

function controller(overrides: Partial<AdminConfig> = {}) {
  const config = {
    getMany: async () => ({}),
    get: async () => undefined,
    snapshot: async () => ({
      config: {},
      flags: {},
      configRevisions: {},
      flagRevisions: {},
    }),
    flag: async () => false,
    update: async () => undefined,
    updateBatch: async () => [],
    setFlag: async () => undefined,
    ...overrides,
  } as unknown as AdminConfig;
  return new AdminIdentityController(
    null as never,
    null as never,
    config,
    null as never,
    null as never,
  );
}

const body = (changes: unknown) =>
  ({ changes }) as Parameters<AdminIdentityController['updateConfigBatch']>[1];

test('PATCH batch with missing changes is a 400, not a crash', async () => {
  const ctl = controller();
  await expect(ctl.updateConfigBatch(admin, body(undefined))).rejects.toBeInstanceOf(
    BadRequestException,
  );
  await expect(ctl.updateConfigBatch(admin, body('nope'))).rejects.toBeInstanceOf(
    BadRequestException,
  );
  await expect(ctl.updateConfigBatch(admin, body([]))).rejects.toBeInstanceOf(BadRequestException);
  await expect(ctl.updateConfigBatch(admin, body([null]))).rejects.toBeInstanceOf(
    BadRequestException,
  );
});

test('PATCH batch surfaces CONCURRENT_MODIFICATION as 409 with the code', async () => {
  const ctl = controller({
    updateBatch: async () => {
      throw new Error('CONCURRENT_MODIFICATION');
    },
  });
  const failure = await ctl
    .updateConfigBatch(admin, body([{ key: 'minOrderPaise', value: '2000', expectedVersion: '1' }]))
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ConflictException);
  expect((failure as ConflictException).getStatus()).toBe(409);
  expect((failure as ConflictException).getResponse()).toMatchObject({
    code: 'CONCURRENT_MODIFICATION',
  });
});

test('PATCH batch returns the service new values and versions', async () => {
  const ctl = controller({
    updateBatch: async (_actor, changes) =>
      changes.map((change) => ({ key: change.key, value: change.value, version: '7' })),
  });
  await expect(
    ctl.updateConfigBatch(
      admin,
      body([{ key: 'minOrderPaise', value: '2000', expectedVersion: '6' }]),
    ),
  ).resolves.toEqual({ updated: [{ key: 'minOrderPaise', value: '2000', version: '7' }] });
});

test('PATCH batch duplicate keys stay a 400 before the service runs', async () => {
  let called = false;
  const ctl = controller({
    updateBatch: async () => {
      called = true;
      return [];
    },
  });
  await expect(
    ctl.updateConfigBatch(
      admin,
      body([
        { key: 'minOrderPaise', value: '1' },
        { key: 'minOrderPaise', value: '2' },
      ]),
    ),
  ).rejects.toBeInstanceOf(BadRequestException);
  expect(called).toBe(false);
});
