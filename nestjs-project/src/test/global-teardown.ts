import type { TestRunLockHolder } from './global-setup';

export default async function globalTeardown(): Promise<void> {
  const holder = globalThis as TestRunLockHolder;
  await holder.__testRunLockRunner?.release();
  await holder.__testRunLockDataSource?.destroy();
  holder.__testRunLockRunner = undefined;
  holder.__testRunLockDataSource = undefined;
}
