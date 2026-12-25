/// <reference types="jest" />
/**
 * One run for every channel (plan F-06/F-07/F-18): voice, typed text and
 * chat cards reach the same visible loop; a question can be answered from
 * either channel; every stop surface aborts the in-flight model request.
 */
import { configureMiloRun, resetMiloRun, useMiloRun } from '../src/agent/run-manager';
import { resetAgentRegistry, setAgentRoute, useAgentUiStore } from '../store/agentUiStore';

jest.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000001' }));
jest.setTimeout(30000);

interface Call { task: string; history: unknown[]; signal?: AbortSignal }
let calls: Call[] = [];
let label = 'Add milk to cart';

function registerAdd() {
  setAgentRoute('/home');
  useAgentUiStore.getState().registerTarget('product:milk.add', {
    measure: async () => ({ x: 20, y: 300, width: 120, height: 44 }),
    activate: () => { label = 'Add milk to cart, 1 in cart'; registerAdd(); },
    meta: { label, kind: 'add-button' },
  });
}

function configure(decide: (call: Call, index: number) => Promise<object>) {
  configureMiloRun({
    getRoute: () => '/home',
    getLocale: () => 'en',
    stepApi: async (req) => {
      const call = { task: req.task, history: req.history, signal: req.signal };
      calls.push(call);
      return decide(call, calls.length - 1) as never;
    },
  });
}

const waitFor = async (predicate: () => boolean, timeoutMs = 5000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

beforeEach(() => {
  calls = [];
  label = 'Add milk to cart';
  registerAdd();
});
afterEach(() => {
  resetMiloRun();
  resetAgentRegistry();
  setAgentRoute(null);
  useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
});

const actThenDone = async (_call: Call, index: number) => (index === 0 ? { action: 'tap', targetId: 'product:milk.add' } : { action: 'done', say: 'Milk added to your cart.' });

test('voice and typed text start the same loop with the same request shape', async () => {
  configure(actThenDone);
  expect(useMiloRun.getState().start('add milk', 'voice')).toBe(true);
  await waitFor(() => useMiloRun.getState().phase === 'idle' && calls.length >= 2);
  const voiceCalls = calls.map((c) => c.task);
  calls = [];
  label = 'Add milk to cart';
  registerAdd();
  expect(useMiloRun.getState().start('add milk', 'text')).toBe(true);
  await waitFor(() => useMiloRun.getState().phase === 'idle' && calls.length >= 2);
  expect(calls.map((c) => c.task)).toEqual(voiceCalls);
  expect(useMiloRun.getState().notice).toBe('Milk added to your cart.');
});

test('a question asked during a voice run can be answered by typing (and vice versa)', async () => {
  configure(async (call, index) => {
    if (index === 0) return { action: 'ask', say: 'Which size — 500 ml or 1 L?' };
    if (index === 1) return { action: 'tap', targetId: 'product:milk.add' };
    return { action: 'done', say: 'Milk 500 ml added.' };
  });
  useMiloRun.getState().start('add milk', 'voice');
  await waitFor(() => useMiloRun.getState().phase === 'asking');
  expect(useMiloRun.getState().question).toBe('Which size — 500 ml or 1 L?');
  useMiloRun.getState().start('500 ml', 'text');
  await waitFor(() => useMiloRun.getState().phase === 'idle' && calls.length >= 3);
  expect(calls[1]!.task).toBe('add milk — user answered: 500 ml');
  expect(calls[1]!.history).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'ask', result: 'asked' })]));
});

test('a new command verb after a question starts fresh instead of answering', async () => {
  configure(async (_call, index) => (index === 0 ? { action: 'ask', say: 'Which size?' } : { action: 'done', say: 'Here are your orders.' }));
  useMiloRun.getState().start('add curd', 'voice');
  await waitFor(() => useMiloRun.getState().phase === 'asking');
  useMiloRun.getState().start('show my orders', 'text');
  await waitFor(() => calls.length >= 2);
  expect(calls[1]!.task).toBe('show my orders');
});

describe('stop works instantly during a pending model call — every surface aborts the request', () => {
  const pendingForever = (call: Call) => new Promise<object>((_resolve, reject) => {
    call.signal?.addEventListener('abort', () => { const error = new Error('Aborted'); error.name = 'AbortError'; reject(error); }, { once: true });
  });
  const surfaces: [string, () => void][] = [
    ['Stop button / double-tap / Android back (store.stop)', () => useAgentUiStore.getState().stop()],
    ['cow tap (run manager stop)', () => useMiloRun.getState().stop()],
  ];
  test.each(surfaces)('%s', async (_name, stop) => {
    configure(pendingForever);
    useMiloRun.getState().start('add milk', 'voice');
    await waitFor(() => calls.length === 1);
    const signal = calls[0]!.signal!;
    expect(signal.aborted).toBe(false);
    const stoppedAt = Date.now();
    stop();
    await waitFor(() => useMiloRun.getState().phase === 'idle', 1000);
    expect(signal.aborted).toBe(true);
    expect(Date.now() - stoppedAt).toBeLessThan(500);
    expect(useAgentUiStore.getState().running).toBe(false);
    // The next request starts a brand-new run immediately.
    configure(actThenDone);
    calls = [];
    expect(useMiloRun.getState().start('add milk', 'text')).toBe(true);
    await waitFor(() => calls.length >= 1);
    expect(calls[0]!.signal?.aborted).toBe(false);
  });
});

test('input while a run is busy is queued into the same run, never a second parallel run', async () => {
  let release!: () => void;
  configure(async (_call, index) => {
    if (index === 0) await new Promise<void>((resolve) => { release = resolve; });
    return { action: 'done', say: 'Okay.' };
  });
  useMiloRun.getState().start('add milk', 'voice');
  await waitFor(() => calls.length === 1);
  useMiloRun.getState().start('and bread', 'text');
  release();
  await waitFor(() => calls.length >= 2 && useMiloRun.getState().phase === 'idle');
  expect(calls[1]!.task).toBe('add milk — user then said: and bread');
});

test('without a host configured, start reports it could not begin', () => {
  configureMiloRun(null);
  expect(useMiloRun.getState().start('add milk', 'text')).toBe(false);
});
