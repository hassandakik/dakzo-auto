import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startNativeSmokeServer } from './mobile-smoke-server.ts';
import { runNativeCommand } from './mobile-command.ts';
import { runIosBuildWithScannerRetry } from './mobile-ios-build.ts';
import type { NativePlatform, NativeSmokeResult } from './mobile-smoke-server.ts';

const platform = process.argv[2];
if (platform !== 'android' && platform !== 'ios') throw new Error('Choose android or ios.');
if (process.env.EXPO_PUBLIC_NATIVE_SMOKE !== '1' || process.env.EXPO_PUBLIC_API_URL !== 'http://127.0.0.1:4100') {
  throw new Error('Native acceptance requires the explicit test application and loopback API.');
}
const root = resolve(import.meta.dirname, '..');
const mobile = resolve(root, 'apps/mobile');
const artifacts = resolve(root, 'artifacts/native', platform);
const bundleId = 'com.dakzo.auto.smoke';
await mkdir(artifacts, { recursive: true });
let deviceId: string | undefined;
let logNumber = 0;

async function command(file: string, args: string[], options: { cwd?: string; capture?: boolean; binary?: boolean; timeout?: number } = {}): Promise<Buffer> {
  const name = `${String(++logNumber).padStart(2, '0')}-${file.split('/').at(-1)!.replace(/[^a-z0-9-]/gi, '_')}`;
  console.log(`Native ${platform}: ${file} ${args.join(' ')}`);
  const log = createWriteStream(resolve(artifacts, `${name}.log`));
  const chunks: Buffer[] = [];
  try {
    await runNativeCommand(file, args, {
      cwd: options.cwd ?? root,
      env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' },
      timeoutMs: options.timeout ?? 1_800_000,
      onStdout: chunk => {
        if (options.capture || options.binary) chunks.push(chunk);
        if (!options.binary) { log.write(chunk); if (!options.capture) process.stdout.write(chunk); }
      },
      onStderr: chunk => { log.write(chunk); process.stderr.write(chunk); },
    });
    return Buffer.concat(chunks);
  } catch (error) {
    throw new Error(`${(error as Error).message} See ${name}.log.`, { cause: error });
  } finally { log.end(); }
}

async function screenshot(name: string) {
  if (platform === 'android') {
    const screenshotBytes = await command('adb', ['exec-out', 'screencap', '-p'], { binary: true, timeout: 30_000 });
    await writeFile(resolve(artifacts, `${name}.png`), screenshotBytes);
  } else {
    await command('xcrun', ['simctl', 'io', deviceId!, 'screenshot', resolve(artifacts, `${name}.png`)], { timeout: 30_000 });
  }
}

async function waitResult(path: string, stage: NativeSmokeResult['stage']): Promise<NativeSmokeResult> {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    let result: NativeSmokeResult | undefined;
    try { result = JSON.parse(await readFile(path, 'utf8')) as NativeSmokeResult; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (result?.status === 'fail') throw new Error(`Native app verification failed: ${result.errorCode ?? 'native_smoke_failed'}.`);
    if (result?.stage === stage) return result;
    await delay(750);
  }
  throw new Error(`Native app did not report ${stage} before the deadline.`);
}

const server = await startNativeSmokeServer(platform as NativePlatform, artifacts);
try {
  if (platform === 'android') {
    const devices = (await command('adb', ['devices'], { capture: true })).toString();
    deviceId = devices.split('\n').map(line => line.trim().split(/\s+/)).find(parts => parts[0]?.startsWith('emulator-') && parts[1] === 'device')?.[0];
    if (!deviceId) throw new Error('An Android emulator must be running.');
    process.env.ANDROID_SERIAL = deviceId;
    await command('adb', ['reverse', 'tcp:4100', 'tcp:4100']);
    await command('./gradlew', [':app:assembleRelease', '-PreactNativeArchitectures=x86_64', '--no-daemon', '--console=plain'], { cwd: resolve(mobile, 'android') });
    await command('adb', ['install', '-r', resolve(mobile, 'android/app/build/outputs/apk/release/app-release.apk')]);
    await command('adb', ['shell', 'am', 'start', '-W', '-n', `${bundleId}/.MainActivity`]);
  } else {
    // Expo 58's device discovery writes a sentinel here before ensuring its
    // parent exists on a fresh runner with telemetry disabled.
    await mkdir(resolve(homedir(), '.expo'), { recursive: true });
    const list = JSON.parse((await command('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { capture: true })).toString()) as {
      devices: Record<string, { name: string; udid: string; state: string; isAvailable: boolean }[]>;
    };
    const candidates = Object.entries(list.devices).filter(([runtime]) => runtime.includes('iOS')).sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }));
    const selected = candidates.flatMap(([, devices]) => devices).find(device => device.isAvailable && device.name.startsWith('iPhone'));
    if (!selected) throw new Error('An installed iPhone simulator is required.');
    deviceId = selected.udid;
    if (selected.state !== 'Booted') await command('xcrun', ['simctl', 'boot', deviceId]);
    await command('xcrun', ['simctl', 'bootstatus', deviceId, '-b']);
    await runIosBuildWithScannerRetry({
      build: timeout => command('npx', ['expo', 'run:ios', '--configuration', 'Release', '--device', deviceId!, '--no-bundler'], { cwd: mobile, timeout }),
      logsDirectory: resolve(mobile, '.expo'),
      artifactsDirectory: resolve(artifacts, 'build'),
      onRetry: remainingMs => console.warn(`Expo's module scanner exceeded its five-second limit. Retrying the same Release build once with ${Math.floor(remainingMs / 1000)} seconds left; first-attempt logs are preserved.`),
    });
  }
  const beforeRestart = await waitResult(server.resultPath, 'restart-ready');
  await writeFile(resolve(artifacts, `${platform}-before-restart.json`), JSON.stringify(beforeRestart, null, 2) + '\n');
  await screenshot('before-process-restart');
  if (platform === 'android') {
    await command('adb', ['shell', 'am', 'force-stop', bundleId]);
    await command('adb', ['shell', 'am', 'start', '-W', '-n', `${bundleId}/.MainActivity`]);
  } else {
    await command('xcrun', ['simctl', 'terminate', deviceId!, bundleId]);
    await command('xcrun', ['simctl', 'launch', deviceId!, bundleId]);
  }
  const beforeDiagnosticRestart = await waitResult(server.resultPath, 'diagnostic-restart-ready');
  await writeFile(resolve(artifacts, `${platform}-diagnostic-before-restart.json`), JSON.stringify(beforeDiagnosticRestart, null, 2) + '\n');
  await screenshot('before-diagnostic-process-restart');
  if (platform === 'android') {
    await command('adb', ['shell', 'am', 'force-stop', bundleId]);
    await command('adb', ['shell', 'am', 'start', '-W', '-n', `${bundleId}/.MainActivity`]);
  } else {
    await command('xcrun', ['simctl', 'terminate', deviceId!, bundleId]);
    await command('xcrun', ['simctl', 'launch', deviceId!, bundleId]);
  }
  const result = await waitResult(server.resultPath, 'complete');
  if (result.status !== 'pass' || !result.serverVerification) throw new Error('Native acceptance did not pass independent server verification.');
  if (!result.checks.includes('Native Bluetooth module bridge responds without requesting radio access')) throw new Error('Native Bluetooth bridge was not verified.');
  if (!result.checks.includes('OS restart restores fixture diagnostic evidence without replaying vehicle commands') || !result.checks.includes('Explicit diagnostic retry stores one shared fixture result without vehicle commands')) throw new Error('Native fixture diagnostics were not verified.');
  if (!result.checks.includes('Native locale selection updates and persists after sign-out')) throw new Error('Native locale selection after sign-out was not verified.');
  await screenshot('native-storage-pass');
  console.log('Native verification', JSON.stringify({ checkpoints: [beforeRestart.checks.length, beforeDiagnosticRestart.checks.length, result.checks.length], server: result.serverVerification }));
  server.beginNativeUiDiagnostics();
  // XCTest's slower gestures need a larger finite budget for the same full flow.
  await command('maestro', ['--device', deviceId!, 'test', '--format', 'junit', '--output', resolve(artifacts, 'native-ui.xml'), '--test-output-dir', resolve(artifacts, 'maestro'), '-e', `PLATFORM=${platform}`, resolve(mobile, 'maestro/accounts.yaml')], { timeout: platform === 'ios' ? 1_200_000 : 420_000 });
  const uiVerification = await server.verifyNativeUi();
  console.log('UI verification', JSON.stringify(uiVerification));
  await screenshot('native-ui-pass');
  await writeFile(resolve(artifacts, 'acceptance.json'), JSON.stringify({ platform, nativeBuild: 'release-test-application', processRestart: true, diagnosticProcessRestart: true, nativeStorage: 'passed', nativeBleBridge: 'passed', diagnosticFixture: 'passed', physicalAdapter: 'not_tested', serverVerification: result.serverVerification, ui: 'passed', uiVerification }, null, 2) + '\n');
  console.log(`Native ${platform} acceptance passed with a real process restart and independent PostgreSQL verification.`);
} catch (error) {
  await screenshot('failure').catch(() => undefined);
  if (platform === 'android') await command('adb', ['logcat', '-d', '-s', 'ReactNativeJS:V', 'AndroidRuntime:E'], { capture: true, timeout: 30_000 }).catch(() => undefined);
  throw error;
} finally { await server.stop(); }
