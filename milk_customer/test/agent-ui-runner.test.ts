/// <reference types="jest" />
import { runUiPlan, type UiAdapters, type UiStep } from '../src/agent/ui-runner';

function fakeAdapters(overrides: Partial<UiAdapters> = {}) {
  const calls: string[] = [];
  const adapters: UiAdapters = {
    navigate: (route) => { calls.push(`navigate:${route}`); },
    measure: async (target) => { calls.push(`measure:${target}`); return { x: 10, y: 20, width: 100, height: 40 }; },
    moveCursor: (rect) => { calls.push(`cursor:${rect.x},${rect.y}`); },
    setHighlight: (target, rect) => { calls.push(`highlight:${target}@${rect ? rect.width : 'null'}`); },
    focusTarget: (target) => { calls.push(`focus:${target}`); return true; },
    setTargetText: (target, text) => { calls.push(`text:${target}=${text}`); return true; },
    submitTarget: (target) => { calls.push(`submit:${target}`); return true; },
    activateTarget: (target) => { calls.push(`activate:${target}`); return true; },
    narrate: (text) => { calls.push(`narrate:${text}`); },
    delay: async () => undefined,
    ...overrides,
  };
  return { adapters, calls };
}

const plan: UiStep[] = [
  { kind: 'navigate', route: '/products', label: 'Searching' },
  { kind: 'focus', target: 'catalog.search', label: 'Searching' },
  { kind: 'type', target: 'catalog.search', text: 'milk', label: 'Searching' },
  { kind: 'submit', target: 'catalog.search', label: 'Searching' },
  { kind: 'highlight', target: 'product:v1', label: 'Adding' },
  { kind: 'tap', target: 'product:v1.add', label: 'Adding', activate: false },
];

test('executes steps in order, typing character by character', async () => {
  const { adapters, calls } = fakeAdapters();
  const report = await runUiPlan(plan, adapters, { aborted: false });
  expect(report).toEqual({ status: 'completed', completedSteps: plan.length });
  expect(calls).toEqual([
    'narrate:Searching', 'navigate:/products',
    'narrate:Searching', 'focus:catalog.search',
    'narrate:Searching', 'text:catalog.search=m', 'text:catalog.search=mi', 'text:catalog.search=mil', 'text:catalog.search=milk',
    'narrate:Searching', 'submit:catalog.search',
    'narrate:Adding', 'measure:product:v1', 'cursor:10,20', 'highlight:product:v1@100',
    'narrate:Adding', 'measure:product:v1.add', 'cursor:10,20', 'highlight:product:v1.add@100',
  ]);
  // Visual tap only: the real add goes through the existing agent action API.
  expect(calls.some(call => call.startsWith('activate:'))).toBe(false);
});

test('tap with activate=true calls activateTarget after highlighting', async () => {
  const { adapters, calls } = fakeAdapters();
  const report = await runUiPlan([{ kind: 'tap', target: 'x', label: 'Tap', activate: true }], adapters, { aborted: false });
  expect(report.status).toBe('completed');
  expect(calls).toContain('activate:x');
});

test('cancellation between steps stops the plan and reports cancelled', async () => {
  const signal = { aborted: false };
  const { adapters, calls } = fakeAdapters({
    focusTarget: () => { signal.aborted = true; return true; },
  });
  const report = await runUiPlan(plan, adapters, signal);
  expect(report.status).toBe('cancelled');
  expect(calls.some(call => call.startsWith('text:'))).toBe(false);
});

test('missing target fails the step and stops the plan', async () => {
  const { adapters, calls } = fakeAdapters({
    measure: async (target) => (target === 'product:v1' ? null : { x: 0, y: 0, width: 10, height: 10 }),
  });
  const report = await runUiPlan(plan, adapters, { aborted: false });
  expect(report.status).toBe('failed');
  expect(report.failedStep).toBe(4);
  expect(calls.some(call => call.includes('product:v1.add'))).toBe(false);
});

test('pauseForUser ends the plan completed without activating anything after it', async () => {
  const { adapters, calls } = fakeAdapters();
  const steps: UiStep[] = [
    { kind: 'highlight', target: 'address.save', label: 'Check' },
    { kind: 'pauseForUser', target: 'address.save', text: 'Tap Save when ready' },
    { kind: 'tap', target: 'address.save', label: 'Never', activate: true },
  ];
  const report = await runUiPlan(steps, adapters, { aborted: false });
  expect(report).toEqual({ status: 'completed', completedSteps: 2 });
  expect(calls.some(call => call.startsWith('activate:'))).toBe(false);
});

test('untypeable target fails the type step', async () => {
  const { adapters } = fakeAdapters({ setTargetText: () => false });
  const report = await runUiPlan([{ kind: 'type', target: 'nope', text: 'x', label: 'Typing' }], adapters, { aborted: false });
  expect(report.status).toBe('failed');
  expect(report.failedStep).toBe(0);
});

test('scroll step executes the adapter scroller with dy and completes', async () => {
  const scrolled: number[] = [];
  const { adapters, calls } = fakeAdapters({
    scrollBy: (dy) => { scrolled.push(dy); return true; },
  });
  const report = await runUiPlan([{ kind: 'scroll', dy: 600, label: 'Looking further down' }], adapters, { aborted: false });
  expect(report).toEqual({ status: 'completed', completedSteps: 1 });
  expect(scrolled).toEqual([600]);
  expect(calls).toEqual(['narrate:Looking further down']);
});

test('scroll step without a scroller fails honestly (unsupported), never fake-ok', async () => {
  const { adapters } = fakeAdapters();
  const report = await runUiPlan([{ kind: 'scroll', dy: 600 }], adapters, { aborted: false });
  expect(report.status).toBe('failed');
  expect(report.failedStep).toBe(0);
  expect(report.error).toBe('scroll unsupported');

  const refusing = fakeAdapters({ scrollBy: () => false });
  const refused = await runUiPlan([{ kind: 'scroll', dy: 600 }], refusing.adapters, { aborted: false });
  expect(refused.status).toBe('failed');
  expect(refused.error).toBe('scroll unsupported');
});
