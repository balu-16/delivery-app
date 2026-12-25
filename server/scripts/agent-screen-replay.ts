/**
 * Print every recorded on-screen agent step of one client run.
 *
 * Rows hold metadata only (route, element count, action, target id, failure,
 * model role/label, tokens, latency, task hash) — no labels, values, typed
 * text or screenshots. Usage:
 *   pnpm agent:screen-replay <runId> [--json]
 */
import { createDatabase, databaseIamRegion } from '../src/platform/database/database.js';
import { AgentScreenSteps } from '../src/modules/agent/infrastructure/screen-steps.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main(): Promise<void> {
  const runId = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  if (!runId || !UUID.test(runId)) throw new Error('Usage: agent:screen-replay <runId> [--json]');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = createDatabase(url, 1, 20000, () => undefined, 20000, databaseIamRegion(process.env));
  try {
    const rows = await new AgentScreenSteps(db.db).replay(runId);
    if (process.argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
      return;
    }
    if (!rows.length) {
      process.stdout.write(`No screen steps recorded for run ${runId}\n`);
      return;
    }
    process.stdout.write(
      `Run ${runId}: ${rows.length} step(s), user ${rows[0]!.user_id}, task ${rows[0]!.task_hash}\n`,
    );
    for (const row of rows) {
      const tokens =
        row.input_tokens === null && row.output_tokens === null
          ? '-'
          : `${row.input_tokens ?? 0}+${row.output_tokens ?? 0}`;
      process.stdout.write(
        [
          `#${row.step_index ?? '?'}`,
          row.created_at,
          `route=${row.route || "''"}`,
          `elements=${row.element_count}`,
          `action=${row.action}`,
          `target=${row.target_id ?? '-'}`,
          `failure=${row.failure ?? '-'}`,
          `role=${row.role}`,
          `model=${row.model ?? '-'}`,
          `tokens=${tokens}`,
          `ms=${row.latency_ms}`,
        ].join(' ') + '\n',
      );
    }
  } finally {
    await db.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
