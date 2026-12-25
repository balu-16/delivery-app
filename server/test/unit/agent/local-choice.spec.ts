import { jest } from '@jest/globals';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import type { AgentEvent } from '../../../src/modules/agent/contracts/agent.js';
import { AgentRuntime } from '../../../src/modules/agent/infrastructure/runtime.js';

/**
 * F-04: a typed answer that completes a cart_choice card never writes the
 * cart. It closes the choice and returns a screen_task card instead.
 */
const USER = '10000000-0000-4000-8000-000000000001';
const THREAD = '10000000-0000-4000-8000-000000000002';
const CHOICE = '10000000-0000-4000-8000-000000000003';
const VARIANT = '10000000-0000-4000-8000-000000000004';
const PRODUCT = '10000000-0000-4000-8000-000000000005';

function scriptedDatabase(handler: (sql: string) => unknown[]) {
  const statements: string[] = [];
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      statements.push(compiled.sql);
      return { rows: handler(compiled.sql) as R[] };
    },
    // eslint-disable-next-line require-yield -- streaming is never used here
    async *streamQuery() {
      throw new Error('not supported');
    },
  };
  const db = new Kysely<Record<string, never>>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () => ({
        init: async () => undefined,
        acquireConnection: async () => connection,
        beginTransaction: async () => undefined,
        commitTransaction: async () => undefined,
        rollbackTransaction: async () => undefined,
        releaseConnection: async () => undefined,
        destroy: async () => undefined,
      }),
    },
  });
  return { db, statements };
}

test('a typed quantity for a cart choice becomes a screen task and writes no cart', async () => {
  const choice = {
    id: CHOICE,
    thread_id: THREAD,
    user_id: USER,
    version: 2,
    variants: [{ productId: PRODUCT, variantId: VARIANT, label: '500 ml', sellingPaise: '3000' }],
    delivery: {},
    question: 'How many packs?',
    status: 'pending',
    expires_at: new Date(Date.now() + 60000),
    result: null,
    selection: { variantId: VARIANT, quantity: null },
  };
  const { db, statements } = scriptedDatabase((sql) => {
    if (sql.includes('UPDATE agent_cart_choices'))
      return [{ ...choice, status: 'superseded', selection: { variantId: VARIANT, quantity: 2 } }];
    if (sql.includes('FROM agent_cart_choices')) return [{ ...choice, expired: false }];
    if (sql.includes('FROM catalog_products')) return [{ name: 'Amul Taaza Toned Milk' }];
    throw new Error(`unexpected statement: ${sql}`);
  });
  const cart = {
    get: jest.fn(async () => null),
    putItem: jest.fn(),
    getOrCreateActiveCart: jest.fn(),
    deleteCart: jest.fn(),
  };
  const runs = {
    replayLocal: jest.fn(async () => null),
    completeLocal: jest.fn(
      async (
        _input: unknown,
        reply: (tx: unknown) => Promise<{ text: string; cards: unknown[] }>,
      ) => ({ ...(await reply(db)), runId: 'run', messageId: 'message' }),
    ),
  };
  const appConfig = {
    get: async (key: string) => (key === 'agent_max_qty_per_line' ? 5 : 300),
  };
  const runtime: AgentRuntime = Object.assign(Object.create(AgentRuntime.prototype), {
    appConfig,
    runs,
    deps: { db, cart },
  });
  const events: AgentEvent[] = [];
  const handled = await runtime.tryLocalReply(
    {
      userId: USER,
      threadId: THREAD,
      clientMessageId: '10000000-0000-4000-8000-000000000006',
      text: '2',
      choice: { choiceId: CHOICE, choiceVersion: 2 },
    },
    (event) => events.push(event),
  );
  expect(handled).toBe(true);
  for (const spy of [cart.putItem, cart.getOrCreateActiveCart, cart.deleteCart])
    expect(spy).not.toHaveBeenCalled();
  expect(
    statements.some((sql) => /agent_tool_operations|INSERT INTO cart|cart_lines/.test(sql)),
  ).toBe(false);
  expect(statements.find((sql) => sql.includes('UPDATE agent_cart_choices'))).toContain(
    "status='superseded'",
  );
  const card = events.find((event) => event.event === 'card');
  expect(card?.data).toMatchObject({
    type: 'screen_task',
    payload: {
      task: 'Add 2 × Amul Taaza Toned Milk 500 ml to the cart',
      actionLabel: 'Do it on screen',
    },
  });
  const text = events
    .filter((event) => event.event === 'message.delta')
    .map((event) => (event.data as { text: string }).text)
    .join('');
  expect(text).toContain('Tap Do it on screen');
  expect(text).not.toMatch(/\badded\b/i);
});
