// Child-process worker for SPK-04 Q08 (crash recovery). Runs a worker whose `spk_hang` task never
// finishes, prints LOCKED once the job starts, and waits to be SIGKILLed by the parent test.
import pg from 'pg';
import { Logger, run } from 'graphile-worker';

const [connectionString] = process.argv.slice(2);
const pgPool = new pg.Pool({ connectionString, application_name: 'pos-worker-crash' });
await run({
  pgPool,
  concurrency: 1,
  noHandleSignals: true,
  pollInterval: 100,
  logger: new Logger(() => () => undefined),
  taskList: {
    spk_hang: async () => {
      process.stdout.write('LOCKED\n');
      await new Promise(() => undefined);
    },
  },
});
