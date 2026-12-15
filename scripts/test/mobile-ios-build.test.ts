import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runIosBuildWithScannerRetry } from '../mobile-ios-build.ts';

// Exact diagnostics captured from Expo autolinking 58.1.0, not an error code
// shared with unrelated compiler/linker failures.
const timeoutWarning = 'warning: Scanning for Expo modules failed, only modules declared in expo-module.config.json will be linked: `ExpoModulesMacros scan-modules` timed out after 5000 ms.';
const providerError = "error: Scanning for @ExpoModule classes didn't complete (see the warnings above), so the module classes of these packages are missing from the modules provider: expo-modules-core, expo-sqlite. Build again to retry the scan, or declare the classes in the package's expo-module.config.json.";
const transientLog = `${timeoutWarning}\n${providerError}\n`;
const failedBuild = '** BUILD FAILED **\n';

async function fixture(run: (paths: { logsDirectory: string; artifactsDirectory: string; logs: (stdout: string, stderr?: string) => Promise<void> }) => Promise<void>) {
  const root = await mkdtemp(resolve(tmpdir(), 'dakzo-ios-build-'));
  const logsDirectory = resolve(root, '.expo');
  const artifactsDirectory = resolve(root, 'artifacts');
  await mkdir(logsDirectory);
  try {
    await run({
      logsDirectory, artifactsDirectory,
      logs: async (stdout, stderr = failedBuild) => {
        await writeFile(resolve(logsDirectory, 'xcodebuild.log'), stdout);
        await writeFile(resolve(logsDirectory, 'xcodebuild-error.log'), stderr);
      },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('the exact scanner failure retries once with the remaining budget and preserves original build logs', async () => fixture(async paths => {
  let elapsed = 0;
  const deadlines: number[] = []; const notices: number[] = [];
  await runIosBuildWithScannerRetry({
    ...paths, now: () => elapsed,
    onRetry: remaining => notices.push(remaining),
    build: async remaining => {
      deadlines.push(remaining);
      if (deadlines.length === 1) {
        elapsed = 2_100_000;
        await paths.logs(transientLog);
        throw new Error('npx failed (1). See 04-npx.log.');
      }
      // The second build cannot accidentally read the first failure as fresh.
      await assert.rejects(readFile(resolve(paths.logsDirectory, 'xcodebuild.log')), { code: 'ENOENT' });
      elapsed += 30_000;
      await paths.logs('** BUILD SUCCEEDED **\n', '');
    },
  });
  assert.deepEqual(deadlines, [2_700_000, 600_000]);
  assert.deepEqual(notices, [600_000]);
  assert.equal(await readFile(resolve(paths.artifactsDirectory, 'attempt-1/xcodebuild.log'), 'utf8'), transientLog);
  assert.equal(await readFile(resolve(paths.artifactsDirectory, 'attempt-1/xcodebuild-error.log'), 'utf8'), failedBuild);
  assert.equal(await readFile(resolve(paths.logsDirectory, 'xcodebuild.log'), 'utf8'), '** BUILD SUCCEEDED **\n');
}));

test('unrelated compiler failures and incomplete scanner evidence are never retried', async () => {
  for (const stdout of [
    'error: Unknown type in Swift source.\n',
    `${timeoutWarning}\n`,
    `${providerError}\n`,
    `${transientLog}/project/Broken.swift:12:3: error: Cannot find a type.\n`,
  ]) await fixture(async paths => {
    let attempts = 0;
    const failure = new Error('npx failed (1). See 04-npx.log.');
    await assert.rejects(runIosBuildWithScannerRetry({
      ...paths, build: async () => { attempts++; await paths.logs(stdout); throw failure; },
    }), error => error === failure);
    assert.equal(attempts, 1);
  });
});

test('command timeouts and an exhausted shared build budget cannot trigger a retry', async () => {
  for (const commandTimedOut of [true, false]) await fixture(async paths => {
    let elapsed = 0; let attempts = 0;
    const failure = new Error(commandTimedOut ? 'npx timed out after 2700000 ms (exit 0). See 04-npx.log.' : 'npx failed (1). See 04-npx.log.');
    await assert.rejects(runIosBuildWithScannerRetry({
      ...paths, now: () => elapsed,
      build: async () => {
        attempts++; await paths.logs(transientLog);
        if (!commandTimedOut) elapsed = 2_700_000;
        throw failure;
      },
    }), error => error === failure);
    assert.equal(attempts, 1);
  });
});

test('a second scanner failure propagates without a third build attempt', async () => fixture(async paths => {
  let attempts = 0;
  const failures = [new Error('npx failed (1). See 04-npx.log.'), new Error('npx failed (1). See 05-npx.log.')];
  await assert.rejects(runIosBuildWithScannerRetry({
    ...paths,
    build: async () => { await paths.logs(transientLog); throw failures[attempts++]; },
  }), error => error === failures[1]);
  assert.equal(attempts, 2);
  assert.equal(await readFile(resolve(paths.artifactsDirectory, 'attempt-1/xcodebuild.log'), 'utf8'), transientLog);
}));

test('stale scanner logs cannot turn an early CLI failure into a retry', async () => fixture(async paths => {
  await paths.logs(transientLog);
  let attempts = 0;
  const failure = new Error('npx failed (1). See 04-npx.log.');
  await assert.rejects(runIosBuildWithScannerRetry({
    ...paths, build: async () => { attempts++; throw failure; },
  }), error => error === failure);
  assert.equal(attempts, 1);
}));
