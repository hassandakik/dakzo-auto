import { spawn } from 'node:child_process';

interface NativeCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  terminationGraceMs?: number;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
}

/** A deadline always fails, including when a CLI handles SIGTERM by exiting zero. */
export function runNativeCommand(file: string, args: string[], options: NativeCommandOptions): Promise<void> {
  const graceMs = options.terminationGraceMs ?? 5_000;
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || !Number.isSafeInteger(graceMs) || graceMs <= 0) {
    return Promise.reject(new Error('Native command deadlines must be positive integer milliseconds.'));
  }

  return new Promise((accept, reject) => {
    // The CI runners are POSIX. A separate group lets a timed-out Expo/npm
    // command terminate its xcodebuild descendants as well as the wrapper.
    const processGroup = process.platform !== 'win32';
    const child = spawn(file, args, {
      cwd: options.cwd, env: options.env, detached: processGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    let terminationError: Error | undefined;
    const terminate = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        if (processGroup) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        // ESRCH means the process group has already finished.
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') terminationError = error as Error;
      }
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      terminate('SIGTERM');
      escalation = setTimeout(() => terminate('SIGKILL'), graceMs);
    }, options.timeoutMs);
    const clearTimers = () => { clearTimeout(timeout); clearTimeout(escalation); };
    child.stdout.on('data', (chunk: Buffer) => options.onStdout?.(chunk));
    child.stderr.on('data', (chunk: Buffer) => options.onStderr?.(chunk));
    child.once('error', error => { clearTimers(); reject(error); });
    child.once('close', (code, signal) => {
      // Also clean up descendants that closed their inherited pipes but kept
      // running after the wrapper exited in response to SIGTERM.
      if (timedOut) terminate('SIGKILL');
      clearTimers();
      if (timedOut) {
        reject(new Error(`${file} timed out after ${options.timeoutMs} ms (${code === null ? signal : `exit ${code}`}).`, { cause: terminationError }));
      } else if (code === 0) accept();
      else reject(new Error(`${file} failed (${code ?? signal}).`));
    });
  });
}
