import { sql } from 'kysely';
import { uuidV7 } from '../../../common/ids/ids.js';
import type { Database } from '../../../platform/database/database.js';
import { dailyAgentUsage } from './runs.js';

/** One metadata-only screen-step row. No labels, values, typed text or images. */
export interface ScreenStepRecord {
  userId: string;
  runId: string | null;
  stepIndex: number | null;
  route: string;
  elementCount: number;
  action: string;
  targetId: string | null;
  /** Decision failure code, 'aborted' for a client disconnect, else null. */
  failure: string | null;
  role: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
  taskHash: string;
}

export interface ScreenStepUsage {
  /** Screen steps since the IST day start (quota refusals excluded). */
  screenSteps: number;
  /** Counted chat + screen-step tokens (same window as the chat budget). */
  tokens: number;
}

export interface ScreenStepStore {
  usageToday(userId: string): Promise<ScreenStepUsage>;
  record(row: ScreenStepRecord): Promise<void>;
}

export interface ScreenStepReplayRow {
  id: string;
  user_id: string;
  run_id: string | null;
  step_index: number | null;
  route: string;
  element_count: number;
  action: string;
  target_id: string | null;
  failure: string | null;
  role: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number;
  task_hash: string;
  created_at: string;
}

const clampInt = (value: number | null, max = 2_147_483_647): number | null =>
  value === null || !Number.isFinite(value) ? null : Math.min(max, Math.max(0, Math.round(value)));

/** Postgres store for screen-step metering, quota and replay (F-22). */
export class AgentScreenSteps implements ScreenStepStore {
  constructor(private readonly db: Database) {}

  async usageToday(userId: string): Promise<ScreenStepUsage> {
    const usage = await dailyAgentUsage(this.db, userId);
    return { screenSteps: usage.screenSteps, tokens: usage.tokens };
  }

  async record(row: ScreenStepRecord): Promise<void> {
    await sql`INSERT INTO agent_screen_steps(id,user_id,run_id,step_index,route,element_count,action,target_id,failure,role,model,input_tokens,output_tokens,latency_ms,task_hash)
      VALUES(${uuidV7()}::uuid,${row.userId}::uuid,${row.runId}::uuid,${clampInt(row.stepIndex, 50)},${row.route.slice(0, 128)},
      ${clampInt(row.elementCount) ?? 0},${row.action.slice(0, 32)},${row.targetId?.slice(0, 128) ?? null},${row.failure?.slice(0, 32) ?? null},
      ${row.role.slice(0, 64)},${row.model?.slice(0, 200) ?? null},${clampInt(row.inputTokens)},${clampInt(row.outputTokens)},
      ${clampInt(row.latencyMs) ?? 0},${row.taskHash})`.execute(this.db);
  }

  /** Every recorded step of one client run, in step order. */
  async replay(runId: string): Promise<ScreenStepReplayRow[]> {
    const rows =
      await sql<ScreenStepReplayRow>`SELECT id::text,user_id::text,run_id::text,step_index,route,element_count,action,target_id,failure,role,model,input_tokens,output_tokens,latency_ms,task_hash,created_at::text
      FROM agent_screen_steps WHERE run_id=${runId}::uuid ORDER BY step_index NULLS LAST,created_at,id`.execute(
        this.db,
      );
    return rows.rows;
  }
}
