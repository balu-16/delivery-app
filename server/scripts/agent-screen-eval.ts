/**
 * Live comparison of the screen agent with and without screenshots on REAL
 * captured app screens (docs/audit-evidence/eval: capture.mjs + tasks.json).
 *
 * For every task it calls the production decision path (same prompt,
 * attempt ladder and validation as POST /screen-step, via decideDetailed)
 * twice: text-only (imageMode 'off') and text+screenshot ('primary_only'),
 * then grades the validated decision against the expected next action.
 * Sends the fixture screens (demo data) to the configured model provider.
 *
 *   pnpm agent:screen-eval [--fixtures ../docs/audit-evidence/eval/fixtures] [--tasks ../docs/audit-evidence/eval/tasks.json] [--out ../docs/audit-evidence/eval/results.json] [--repeat 1]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { readEnv } from '../src/config/env.schema.js';
import { ConfigService } from '../src/config/config.service.js';
import type { ScreenDecision } from '../src/modules/agent/contracts/screen-step.js';
import { ScreenStepService } from '../src/modules/agent/infrastructure/screen-step.js';

interface Expectation {
  action: string;
  targetId?: string;
  listId?: string;
  key?: string;
  route?: string;
  direction?: string;
  textIncludes?: string;
  sayIncludes?: string[];
}
interface Task {
  id: string;
  screen: string;
  kind: string;
  task: string;
  expect: Expectation[];
}
interface Fixture {
  screen: string;
  route: string;
  snapshot: unknown;
  imageBase64: string;
}

function matches(decision: ScreenDecision, expectation: Expectation): boolean {
  if (decision.action !== expectation.action) return false;
  if (expectation.targetId && decision.targetId !== expectation.targetId) return false;
  if (expectation.listId && decision.listId !== expectation.listId) return false;
  if (expectation.key && decision.key !== expectation.key) return false;
  if (expectation.route && decision.route !== expectation.route) return false;
  if (expectation.direction && (decision.direction ?? 'down') !== expectation.direction)
    return false;
  if (
    expectation.textIncludes &&
    !(decision.text ?? '').toLowerCase().includes(expectation.textIncludes.toLowerCase())
  )
    return false;
  if (expectation.sayIncludes) {
    const say = (decision.say ?? '').toLowerCase();
    if (!expectation.sayIncludes.some((needle) => say.includes(needle.toLowerCase()))) return false;
  }
  return true;
}

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      fixtures: { type: 'string', default: '../docs/audit-evidence/eval/fixtures' },
      tasks: { type: 'string', default: '../docs/audit-evidence/eval/tasks.json' },
      out: { type: 'string', default: '../docs/audit-evidence/eval/results.json' },
      repeat: { type: 'string', default: '1' },
    },
  });
  const tasks = JSON.parse(await readFile(values.tasks!, 'utf8')) as Task[];
  const service = new ScreenStepService(new ConfigService(readEnv(process.env)));
  const modes = [
    { name: 'text-only', imageMode: 'off' as const },
    { name: 'text+screenshot', imageMode: 'primary_only' as const },
  ];
  const repeat = Math.max(1, Number(values.repeat) || 1);
  const rows: Record<string, unknown>[] = [];
  const fixtures = new Map<string, Fixture>();
  for (const task of tasks) {
    if (!fixtures.has(task.screen))
      fixtures.set(
        task.screen,
        JSON.parse(
          await readFile(join(values.fixtures!, `${task.screen}.json`), 'utf8'),
        ) as Fixture,
      );
    const fixture = fixtures.get(task.screen)!;
    for (let attempt = 0; attempt < repeat; attempt += 1) {
      for (const mode of modes) {
        const started = Date.now();
        let decision: ScreenDecision;
        let role = 'error';
        let model: string | null = null;
        let inputTokens: number | null = null;
        let outputTokens: number | null = null;
        try {
          const outcome = await service.decideDetailed(
            {
              task: task.task,
              locale: 'en',
              snapshot: fixture.snapshot as never,
              history: [],
              imageBase64: fixture.imageBase64,
            },
            { imageMode: mode.imageMode },
          );
          ({ decision, role, model, inputTokens, outputTokens } = outcome);
        } catch (error) {
          decision = {
            action: 'done',
            failure: 'model-unavailable',
            say: error instanceof Error ? error.message.slice(0, 120) : 'error',
          } as ScreenDecision;
        }
        const ms = Date.now() - started;
        const correct = task.expect.some((expectation) => matches(decision, expectation));
        rows.push({
          id: task.id,
          screen: task.screen,
          kind: task.kind,
          mode: mode.name,
          attempt,
          correct,
          ms,
          role,
          model,
          inputTokens,
          outputTokens,
          decision,
        });
        process.stdout.write(
          `${task.id} ${mode.name.padEnd(16)} ${correct ? 'PASS' : 'FAIL'} ${String(ms).padStart(6)}ms ${role.padEnd(14)} ${decision.action}${decision.targetId ? ` ${decision.targetId.replace(/0000000-0000-4000-8000-0000000/, '…')}` : ''}${decision.listId ? ` ${decision.listId}:${decision.key?.slice(-4)}` : ''}${decision.failure ? ` [${decision.failure}]` : ''} ${(decision.say ?? '').slice(0, 70)}\n`,
        );
      }
    }
  }
  const summary = modes.map((mode) => {
    const mine = rows.filter((row) => row.mode === mode.name);
    const byKind = Object.fromEntries(
      [...new Set(tasks.map((task) => task.kind))].map((kind) => {
        const subset = mine.filter((row) => row.kind === kind);
        return [kind, `${subset.filter((row) => row.correct).length}/${subset.length}`];
      }),
    );
    const ms = mine.map((row) => row.ms as number);
    const sum = (key: string) =>
      mine.reduce((acc, row) => acc + ((row[key] as number | null) ?? 0), 0);
    return {
      mode: mode.name,
      correct: `${mine.filter((row) => row.correct).length}/${mine.length}`,
      byKind,
      p50ms: percentile(ms, 50),
      p95ms: percentile(ms, 95),
      avgInputTokens: Math.round(sum('inputTokens') / Math.max(1, mine.length)),
      avgOutputTokens: Math.round(sum('outputTokens') / Math.max(1, mine.length)),
      roles: [...new Set(mine.map((row) => row.role as string))],
      models: [...new Set(mine.map((row) => row.model as string | null).filter(Boolean))],
    };
  });
  await writeFile(
    values.out!,
    `${JSON.stringify({ ranAt: new Date().toISOString(), repeat, summary, rows }, null, 2)}\n`,
  );
  process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
