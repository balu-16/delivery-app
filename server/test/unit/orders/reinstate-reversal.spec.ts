import { jest } from '@jest/globals';

// WC3: compensation must reverse BOTH the plain order spend reference and
// the reinstate re-spend reference (`${orderId}:reinstate`, written by the
// reinstate path in order-service). All sql in the touched paths is stubbed
// to resolve empty results; the wallet is a recording fake.
const actualKysely = await import('kysely');
jest.unstable_mockModule('kysely', () => ({
  ...actualKysely,
  sql: () => ({ execute: async () => ({ rows: [] }) }),
}));

const { OrderCompensationService } =
  await import('../../../src/modules/orders/infrastructure/order-compensation.js');

const ORDER_ID = '01a00000-0000-7000-8000-000000000001';

function makeService(row: Record<string, unknown>) {
  const reverseSpend = jest.fn(async (..._args: unknown[]) => true);
  const service = new OrderCompensationService(
    {} as never,
    { lock: async () => row } as never,
    { release: async () => undefined } as never,
    { release: async () => undefined } as never,
    {
      refundableCapacity: async () => [],
      dispatchRefund: async () => undefined,
    } as never,
    { reverseSpend } as never,
  );
  return { service, reverseSpend };
}

const baseRow = {
  id: ORDER_ID,
  wallet_promo_paise: '100',
  wallet_cash_paise: '50',
  version: 3,
  order_number: 'DD-1',
  metadata: {},
};

test('WC3: compensation reverses plain and reinstate spend references', async () => {
  const { service, reverseSpend } = makeService({ ...baseRow });
  await service.compensate(
    ORDER_ID,
    { reason: 'EXPIRED', actor: { type: 'SYSTEM', id: 'sys-1' } as never, refundCaptured: false },
    {} as never,
  );
  expect(reverseSpend.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
    ORDER_ID,
    `${ORDER_ID}:reinstate`,
  ]);
});

test('WC3: zero wallet amounts skip reversal entirely', async () => {
  const { service, reverseSpend } = makeService({
    ...baseRow,
    wallet_promo_paise: '0',
    wallet_cash_paise: '0',
  });
  await service.compensate(
    ORDER_ID,
    { reason: 'EXPIRED', actor: { type: 'SYSTEM', id: 'sys-1' } as never, refundCaptured: false },
    {} as never,
  );
  expect(reverseSpend).not.toHaveBeenCalled();
});
