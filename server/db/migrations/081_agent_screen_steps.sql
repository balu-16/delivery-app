-- Up Migration
-- On-screen agent step log (F-22): one metadata-only row per screen-step
-- decision, used for the daily step quota, token metering and run replay.
-- No element labels, input values, typed text or screenshots are stored; the
-- task is kept only as a hash. Rows follow agent_thread_retention_days and
-- are removed on account erasure.
CREATE TABLE agent_screen_steps (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NULL,
  step_index integer NULL CHECK (step_index IS NULL OR step_index BETWEEN 0 AND 50),
  route text NOT NULL,
  element_count integer NOT NULL CHECK (element_count >= 0),
  action text NOT NULL,
  target_id text NULL,
  failure text NULL,
  role text NOT NULL,
  model text NULL,
  input_tokens integer NULL CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer NULL CHECK (output_tokens IS NULL OR output_tokens >= 0),
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  task_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_screen_steps_user_created ON agent_screen_steps(user_id, created_at);
CREATE INDEX agent_screen_steps_run ON agent_screen_steps(run_id, step_index) WHERE run_id IS NOT NULL;
CREATE INDEX agent_screen_steps_created ON agent_screen_steps(created_at);

-- Down Migration
DROP TABLE agent_screen_steps;
