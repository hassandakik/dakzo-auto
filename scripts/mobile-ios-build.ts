import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const buildLogNames = ['xcodebuild.log', 'xcodebuild-error.log'] as const;
const scannerTimeoutWarning = 'warning: Scanning for Expo modules failed, only modules declared in expo-module.config.json will be linked: `ExpoModulesMacros scan-modules` timed out after 5000 ms.';
const missingProviderError = "error: Scanning for @ExpoModule classes didn't complete (see the warnings above), so the module classes of these packages are missing from the modules provider: expo-modules-core, expo-sqlite. Build again to retry the scan, or declare the classes in the package's expo-module.config.json.";

interface IosBuildOptions {
  build: (timeoutMs: number) => Promise<unknown>;
  logsDirectory: string;
  artifactsDirectory: string;
  budgetMs?: number;
  now?: () => number;
  onRetry?: (remainingMs: number) => void;
}

function isScannerTimeout(error: unknown, stdout: string, stderr: string): boolean {
  // A native-command deadline or signal is never a retryable build failure.
  if (!(error instanceof Error) || !/^npx failed \([1-9]\d*\)\./.test(error.message)) return false;
  const lines = stdout.split(/\r?\n/).map(line => line.trim());
  const errors = [...lines, ...stderr.split(/\r?\n/).map(line => line.trim())].filter(line => /\berror:/i.test(line));
  return lines.includes(scannerTimeoutWarning)
    && errors.length === 1 && errors[0] === missingProviderError
    && stderr.includes('** BUILD FAILED **') && !stdout.includes('** BUILD SUCCEEDED **');
}

/** Retry only Expo autolinking 58.1.0's five-second scanner failure, once, incrementally. */
export async function runIosBuildWithScannerRetry(options: IosBuildOptions): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const budgetMs = options.budgetMs ?? 2_700_000;
  if (!Number.isSafeInteger(budgetMs) || budgetMs <= 0) throw new Error('The iOS build budget must be positive integer milliseconds.');
  const deadline = now() + budgetMs;

  for (let attempt = 1; attempt <= 2; attempt++) {
    // Expo writes these files only once xcodebuild finishes. Old logs must not
    // turn an unrelated early CLI failure into a scanner retry.
    await Promise.all(buildLogNames.map(name => rm(resolve(options.logsDirectory, name), { force: true })));
    const remainingMs = Math.floor(deadline - now());
    if (remainingMs <= 0) throw new Error('The shared iOS build deadline expired.');
    try {
      await options.build(remainingMs);
      if (now() >= deadline) throw new Error('The shared iOS build deadline expired.');
      return;
    } catch (error) {
      if (attempt !== 1) throw error;
      let logs: string[];
      try {
        logs = await Promise.all(buildLogNames.map(name => readFile(resolve(options.logsDirectory, name), 'utf8')));
      } catch { throw error; }
      if (!isScannerTimeout(error, logs[0], logs[1])) throw error;

      const savedLogs = resolve(options.artifactsDirectory, 'attempt-1');
      await mkdir(savedLogs, { recursive: true });
      await Promise.all(buildLogNames.map((name, index) => writeFile(resolve(savedLogs, name), logs[index])));
      const retryRemainingMs = Math.floor(deadline - now());
      if (retryRemainingMs <= 0) throw error;
      options.onRetry?.(retryRemainingMs);
      // No clean/prebuild or module exclusions: the same Release build reruns
      // its failed scan and must still compile every required native module.
    }
  }
}
