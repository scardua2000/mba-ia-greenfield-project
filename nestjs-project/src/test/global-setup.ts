import 'dotenv/config';
import { DataSource, QueryRunner } from 'typeorm';
import { createTestDataSource } from './create-test-data-source';

const TEST_RUN_LOCK_KEY = 730301;
const RETRY_INTERVAL_MS = 2000;
const MAX_WAIT_MS = 15 * 60 * 1000;

export interface TestRunLockHolder {
  __testRunLockDataSource?: DataSource;
  __testRunLockRunner?: QueryRunner;
}

export default async function globalSetup(): Promise<void> {
  const dataSource = createTestDataSource([], { synchronize: false });

  try {
    await dataSource.initialize();
  } catch {
    // No database reachable: only DB-free suites can run, nothing to serialize.
    return;
  }

  const runner = dataSource.createQueryRunner();
  const startedAt = Date.now();
  let announced = false;
  for (;;) {
    const rows = (await runner.query(
      'SELECT pg_try_advisory_lock($1) AS acquired',
      [TEST_RUN_LOCK_KEY],
    )) as { acquired: boolean }[];
    if (rows[0].acquired) break;

    if (!announced) {
      console.log(
        '\nAnother test run is using the shared database; waiting for it to finish...',
      );
      announced = true;
    }
    if (Date.now() - startedAt > MAX_WAIT_MS) {
      await runner.release();
      await dataSource.destroy();
      throw new Error(
        'Timed out waiting for another test run to release the shared database lock.',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_INTERVAL_MS));
  }

  const holder = globalThis as TestRunLockHolder;
  holder.__testRunLockDataSource = dataSource;
  holder.__testRunLockRunner = runner;
}
