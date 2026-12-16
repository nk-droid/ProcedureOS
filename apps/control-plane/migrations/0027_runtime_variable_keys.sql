-- 0027_runtime_variable_keys — owner S10 (T10-018).
-- Run variables are keyed by their PDL path root (S10 design §3.2): `inputs.<name>` for run
-- inputs and `<nodeId>.<name>` for node outputs, which the reducer reads back as
-- `nodes.<id>.output.<name>`. The 0022 key check allowed a bare identifier only, so a run with
-- inputs could not be persisted. Keys now follow the node-ID alphabet, dots included.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

ALTER TABLE public.execution_variables
  DROP CONSTRAINT IF EXISTS execution_variables_key_ck;
ALTER TABLE public.execution_variables
  ADD CONSTRAINT execution_variables_key_ck
    CHECK (key ~ '^[A-Za-z][A-Za-z0-9_.-]*$' AND length(key) <= 256);
