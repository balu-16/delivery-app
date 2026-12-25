import { jest } from '@jest/globals';
import { createWriteTools } from '../../../src/modules/agent/infrastructure/write-tools.js';
import { AgentToolKit } from '../../../src/modules/agent/infrastructure/tool-kit.js';
import { AgentCandidateStore } from '../../../src/modules/agent/infrastructure/product-candidates.js';

/**
 * F-01, F-02, F-04: chat write tools validate, then propose. They never call
 * a write dependency; the customer starts the change from a card and the
 * on-screen agent performs it visibly.
 */
type Event = { event: string; data?: { type?: string; payload?: Record<string, unknown> } };
type TestTool = {
  invoke(
    input: Record<string, unknown>,
    runtime: { toolCallId: string; writer?: (event: Event) => void },
  ): Promise<string>;
};

const USER = 'user-1';
const THREAD = 'thread-1';
const MESSAGE = 'msg-1';
const BUTTER = '20000000-0000-4000-8000-000000000002';
const ADDRESS = '40000000-0000-4000-8000-000000000001';
const ORDER = '0193a2b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
const SCREEN_TASK_NOTE =
  'The customer taps Do it on screen and Milo does it visibly. Never say it is done.';

function writeSpies() {
  return {
    transaction: jest.fn(),
    putItem: jest.fn(),
    deleteCart: jest.fn(),
    getOrCreateActiveCart: jest.fn(),
    createAddress: jest.fn(),
    supportCreate: jest.fn(),
  };
}

function setup(userText: string, overrides: { cartLines?: unknown[] } = {}) {
  const spies = writeSpies();
  const store = new AgentCandidateStore();
  store.set(USER, MESSAGE, [
    {
      productId: 'p-butter',
      variantId: BUTTER,
      productKey: 'butter',
      phrase: 'Butter',
      name: 'Butter',
      variantName: '100 g',
      sellingPaise: '6000',
      availability: 'IN_STOCK',
      maxPerOrder: 10,
    },
  ]);
  const deps = {
    db: { transaction: spies.transaction },
    cart: {
      get: async () => ({ cartId: 'cart', version: 3, lines: overrides.cartLines ?? [] }),
      putItem: spies.putItem,
      deleteCart: spies.deleteCart,
      getOrCreateActiveCart: spies.getOrCreateActiveCart,
    },
    addresses: {
      list: async () => [{ id: ADDRESS, line1: '12 MG Road', pincode: '560001', isDefault: true }],
      create: spies.createAddress,
    },
    support: { create: spies.supportCreate },
  };
  const tools = createWriteTools(
    deps as never,
    {
      userId: USER,
      threadId: THREAD,
      maxQuantity: 10,
      userText,
      clientMessageId: MESSAGE,
      candidates: store,
    },
    new AgentToolKit(10),
  );
  const events: Event[] = [];
  const tool = (name: string) => tools.find((item) => item.name === name)! as unknown as TestTool;
  const call = async (name: string, input: Record<string, unknown>) =>
    JSON.parse(
      await tool(name).invoke(input, {
        toolCallId: `${name}-call`,
        writer: (event) => events.push(event),
      }),
    ) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };
  const cards = () => events.filter((event) => event.event === 'card').map((event) => event.data!);
  const expectNoWrites = () => {
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  };
  return { call, cards, expectNoWrites };
}

test('set_cart_item_qty proposes a screen task for a resolved product and writes nothing', async () => {
  const { call, cards, expectNoWrites } = setup('Change the butter to 3');
  const outcome = await call('set_cart_item_qty', { variantId: BUTTER, quantity: 3 });
  expect(outcome).toEqual({
    ok: true,
    data: {
      proposed: true,
      task: 'Set Butter (100 g) to 3 in the cart',
      note: SCREEN_TASK_NOTE,
    },
  });
  expect(cards()).toEqual([
    expect.objectContaining({
      type: 'screen_task',
      payload: expect.objectContaining({
        task: 'Set Butter (100 g) to 3 in the cart',
        actionLabel: 'Do it on screen',
      }),
    }),
  ]);
  expectNoWrites();
});

test('set_cart_item_qty with zero proposes a removal', async () => {
  const { call, cards, expectNoWrites } = setup('Remove the butter please');
  const outcome = await call('set_cart_item_qty', { variantId: BUTTER, quantity: 0 });
  expect(outcome.data?.task).toBe('Remove Butter (100 g) from the cart');
  expect(cards()[0]!.payload!.task).toBe('Remove Butter (100 g) from the cart');
  expectNoWrites();
});

test('set_cart_item_qty keeps product resolution: an unresolved variant is refused', async () => {
  const { call, cards, expectNoWrites } = setup('Change the butter to 3');
  const outcome = await call('set_cart_item_qty', {
    variantId: '20000000-0000-4000-8000-000000000099',
    quantity: 3,
  });
  expect(outcome.ok).toBe(false);
  expect(outcome.error?.code).toBe('CANDIDATE_NOT_RESOLVED');
  expect(cards()).toEqual([]);
  expectNoWrites();
});

test('set_cart_item_qty keeps quantity and address validation', async () => {
  const { call, expectNoWrites } = setup('Change the butter to 30');
  expect((await call('set_cart_item_qty', { variantId: BUTTER, quantity: 30 })).error?.code).toBe(
    'INVALID_QUANTITY',
  );
  expect(
    (
      await call('set_cart_item_qty', {
        variantId: BUTTER,
        quantity: 2,
        addressId: '40000000-0000-4000-8000-000000000999',
      })
    ).error?.code,
  ).toBe('ADDRESS_NOT_FOUND');
  expectNoWrites();
});

test('clear_cart proposes emptying the cart and never deletes it', async () => {
  const { call, cards, expectNoWrites } = setup('Clear my cart', {
    cartLines: [{ variantId: BUTTER }, { variantId: 'other' }],
  });
  const outcome = await call('clear_cart', {});
  expect(outcome).toEqual({
    ok: true,
    data: {
      proposed: true,
      itemCount: 2,
      task: 'Remove every item from the cart',
      note: SCREEN_TASK_NOTE,
    },
  });
  expect(cards()).toEqual([
    expect.objectContaining({
      type: 'screen_task',
      payload: expect.objectContaining({ task: 'Remove every item from the cart' }),
    }),
  ]);
  expectNoWrites();
});

test('clear_cart on an empty cart proposes nothing', async () => {
  const { call, cards, expectNoWrites } = setup('Clear my cart');
  expect((await call('clear_cart', {})).data).toMatchObject({ proposed: false, itemCount: 0 });
  expect(cards()).toEqual([]);
  expectNoWrites();
});

test('select_address_for_order proposes the visible address choice and never repoints the cart', async () => {
  const { call, cards, expectNoWrites } = setup('Deliver to my home address');
  const outcome = await call('select_address_for_order', { addressId: ADDRESS });
  expect(outcome.data).toEqual({
    proposed: true,
    task: 'Choose the delivery address 12 MG Road, 560001',
    note: SCREEN_TASK_NOTE,
  });
  expect(cards()[0]).toMatchObject({
    type: 'screen_task',
    payload: { task: 'Choose the delivery address 12 MG Road, 560001' },
  });
  expect(
    (
      await call('select_address_for_order', {
        addressId: '40000000-0000-4000-8000-000000000999',
      })
    ).error?.code,
  ).toBe('ADDRESS_NOT_FOUND');
  expectNoWrites();
});

test('report_order_issue proposes a support task and never creates a ticket', async () => {
  const { call, cards, expectNoWrites } = setup('My curd was missing');
  const outcome = await call('report_order_issue', {
    category: 'missing_item',
    orderId: ORDER,
    description: 'The curd   was missing from the bag',
  });
  const task =
    'Open order 0193a2b4 and report this problem to support: Missing item: The curd was missing from the bag';
  expect(outcome.data).toEqual({ proposed: true, task, note: SCREEN_TASK_NOTE });
  expect(cards()).toEqual([
    expect.objectContaining({ type: 'screen_task', payload: expect.objectContaining({ task }) }),
  ]);
  const withoutOrder = await call('report_order_issue', {
    category: 'late',
    description: 'Still waiting',
  });
  expect(withoutOrder.data?.task).toBe(
    'Open Help and support and report this problem: Late delivery: Still waiting',
  );
  expectNoWrites();
});

test('escalate_to_human opens the support screen prefilled and never calls support.create', async () => {
  const { call, cards, expectNoWrites } = setup('I want to talk to a person');
  const outcome = await call('escalate_to_human', {
    orderId: ORDER,
    summary: 'Customer wants a person about a <b>late</b> order',
  });
  expect(outcome).toEqual({
    ok: true,
    data: {
      proposed: true,
      note: 'The customer reviews the message and taps Send themselves.',
    },
  });
  expect(cards()).toEqual([
    expect.objectContaining({
      type: 'info',
      payload: expect.objectContaining({
        options: [
          expect.objectContaining({
            action: 'open_screen',
            payload: {
              screen: 'support',
              message: 'Customer wants a person about a late order',
              orderId: ORDER,
            },
          }),
        ],
      }),
    }),
  ]);
  expectNoWrites();
});
