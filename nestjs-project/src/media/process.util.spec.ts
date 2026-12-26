import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProcessError, redactUrls, runProcess } from './process.util';

describe('runProcess', () => {
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'process-util-'));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('should return stdout and stderr of a process that succeeds', async () => {
    const result = await runProcess(process.execPath, [
      '-e',
      "process.stdout.write('out'); process.stderr.write('err');",
    ]);

    expect(result).toEqual({ stdout: 'out', stderr: 'err' });
  });

  it('should pass arguments without shell interpretation', async () => {
    const marker = join(directory, 'injected');
    const hostile = `; touch "${marker}" #`;

    const { stdout } = await runProcess(process.execPath, [
      '-e',
      'process.stdout.write(process.argv[1])',
      hostile,
    ]);

    expect(stdout).toBe(hostile);
    await expect(stat(marker)).rejects.toThrow();
  });

  it('should keep spaces, ampersands, quotes and a dollar sign inside one argument', async () => {
    const tricky = `a b & c "d" 'e' $HOME \`x\``;

    const { stdout } = await runProcess(process.execPath, [
      '-e',
      'process.stdout.write(process.argv[1])',
      tricky,
    ]);

    expect(stdout).toBe(tricky);
  });

  it('should kill a process that exceeds the timeout and reject', async () => {
    const started = Date.now();

    const error: unknown = await runProcess(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)'],
      { timeoutMs: 300 },
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProcessError);
    expect((error as ProcessError).timedOut).toBe(true);
    expect((error as ProcessError).message).toContain('was killed');
    expect(Date.now() - started).toBeLessThan(10000);
  });

  it('should not leave the killed process running', async () => {
    const pidFile = join(directory, 'pid');
    const script = `require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)`;

    await runProcess(process.execPath, ['-e', script, pidFile], {
      timeoutMs: 1500,
    }).catch(() => undefined);

    const pid = Number(await readFile(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('should reject with the exit code and stderr of a process that fails', async () => {
    const error: unknown = await runProcess(process.execPath, [
      '-e',
      "process.stderr.write('boom'); process.exit(3);",
    ]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProcessError);
    expect((error as ProcessError).exitCode).toBe(3);
    expect((error as ProcessError).timedOut).toBe(false);
    expect((error as ProcessError).stderr).toBe('boom');
  });

  it('should not leak the query string of a URL into the error message or stderr', async () => {
    const url =
      'http://storage:9000/videos/a/source.mp4?X-Amz-Signature=SECRETSIG&X-Amz-Credential=KEYID';

    const error: unknown = await runProcess(process.execPath, [
      '-e',
      'process.stderr.write(process.argv[1] + " not found"); process.exit(1);',
      url,
    ]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProcessError);
    const failure = error as ProcessError;
    expect(failure.message).not.toContain('SECRETSIG');
    expect(failure.message).not.toContain('KEYID');
    expect(failure.stderr).not.toContain('SECRETSIG');
    expect(failure.stderr).toContain('http://storage:9000/videos/a/source.mp4');
  });

  it('should name the failure code when the program does not exist', async () => {
    const error: unknown = await runProcess(
      'definitely-not-a-program',
      [],
    ).catch((e: unknown) => e);

    expect((error as ProcessError).message).toContain('ENOENT');
  });

  it('should reject when the program does not exist', async () => {
    const error: unknown = await runProcess(
      'definitely-not-a-program',
      [],
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProcessError);
    expect((error as ProcessError).timedOut).toBe(false);
  });

  it('should reject when the output exceeds the buffer', async () => {
    await expect(
      runProcess(
        process.execPath,
        ['-e', "process.stdout.write('x'.repeat(5000))"],
        { maxOutputBytes: 1000 },
      ),
    ).rejects.toBeInstanceOf(ProcessError);
  });

  it('should not block the event loop while the child runs', async () => {
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
    }, 20);

    await runProcess(process.execPath, [
      '-e',
      'const end = Date.now() + 400; while (Date.now() < end) {}',
    ]);
    clearInterval(interval);

    expect(ticks).toBeGreaterThanOrEqual(5);
  });
});

describe('redactUrls', () => {
  it('should keep the path and drop the query of every URL in the text', () => {
    expect(redactUrls('a http://h/p?x=1&y=2 b https://h2/q?z=3 c')).toBe(
      'a http://h/p?[redacted] b https://h2/q?[redacted] c',
    );
  });

  it('should leave a URL without a query and plain text untouched', () => {
    expect(redactUrls('http://h/p and a plain? question')).toBe(
      'http://h/p and a plain? question',
    );
  });
});
