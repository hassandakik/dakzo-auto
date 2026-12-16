import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { createServer, request as proxyRequest } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Database, grantRuntimePrivileges, runMigrations } from '@dakzo/database';
import { createApiServer } from '../apps/api/src/server.ts';
import { traceUiProxyExchange } from './mobile-ui-trace.ts';
import type { UiProxyTraceEvent } from './mobile-ui-trace.ts';

export type NativePlatform = 'android' | 'ios';
export type NativeSmokeResult = {
  platform: NativePlatform;
  stage: 'restart-ready' | 'diagnostic-restart-ready' | 'complete';
  status: 'waiting' | 'pass' | 'fail';
  checks: string[];
  errorCode?: string;
  serverVerification?: { customers: number; vehicles: number; jobs: number; receipts: number; customerEvents: number; noteVerified: boolean; linked: boolean; diagnostics: number; fixtureDiagnosticsOnly: boolean; diagnosticLinked: boolean };
};

const listen = (server: Server, port: number) => new Promise<void>((accept, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); accept(); });
});
const close = (server: Server) => new Promise<void>(accept => { server.closeAllConnections(); server.close(() => accept()); });

/** A runner-only gateway. It is never imported by the API's production entry point. */
export async function startNativeSmokeServer(platform: NativePlatform, artifactDirectory: string) {
  if (process.env.EXPO_PUBLIC_NATIVE_SMOKE !== '1') throw new Error('Native smoke flag is required.');
  const databaseUrl = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)
    || !['localhost', '127.0.0.1'].includes(databaseUrl.hostname)
    || databaseUrl.search !== '' || databaseUrl.hash !== ''
    || !/^\/(?:dakzo_native|dakzo_test|dakzo_phase[0-9]+)$/.test(databaseUrl.pathname)) {
    throw new Error('Native checks require a disposable loopback test database.');
  }
  const admin = new Database(databaseUrl.href);
  const role = `dakzo_native_${randomUUID().replaceAll('-', '')}`;
  const password = randomBytes(32).toString('base64url');
  let runtime: Database | undefined;
  let api: Server | undefined;
  let gateway: Server | undefined;
  let roleCreated = false;
  let stopped = false;
  let restartReady = false;
  let diagnosticRestartReady = false;
  let terminal = false;
  let nativeAccepted = false;
  let uiDiagnosticsStarted = false;
  let uiRequestSequence = 0;
  const uiRequestLimit = 24;
  const uiRequests = { login: 0, snapshot: 0 };
  const uiResponses = { login: {} as Record<string, number>, snapshot: {} as Record<string, number> };
  const resultPath = resolve(artifactDirectory, `${platform}-native-result.json`);
  await mkdir(artifactDirectory, { recursive: true });

  function beginNativeUiDiagnostics() {
    if (!nativeAccepted || stopped || uiDiagnosticsStarted) throw new Error('Native UI diagnostics require one accepted native run.');
    uiDiagnosticsStarted = true;
    console.log('Native UI HTTP diagnostics started (method, sanitized route, stage, status and duration only).');
  }

  function traceNativeUiRequest(method: string | undefined, path: string | undefined, response: ServerResponse) {
    if (!uiDiagnosticsStarted) return;
    const kind = method === 'POST' && path === '/api/v1/mobile/auth/login' ? 'login'
      : method === 'GET' && /^\/api\/v1\/garages\/[0-9a-f-]{36}\/workshop$/i.test(path ?? '') ? 'snapshot' : null;
    if (!kind) return;
    uiRequests[kind]++;
    const sequence = ++uiRequestSequence;
    if (sequence > uiRequestLimit) return;
    const route = kind === 'login' ? '/api/v1/mobile/auth/login' : '/api/v1/garages/:garageId/workshop';
    const startedAt = performance.now();
    let recorded = false;
    console.log('Native UI HTTP ' + JSON.stringify({ sequence, event: 'request', method, route }));
    const record = (outcome: 'finished' | 'closed') => {
      if (recorded) return;
      recorded = true;
      const status = response.headersSent ? response.statusCode : null;
      const key = `${outcome}:${status ?? 'none'}`;
      uiResponses[kind][key] = (uiResponses[kind][key] ?? 0) + 1;
      console.log('Native UI HTTP ' + JSON.stringify({ sequence, event: 'response', method, route, outcome, status, durationMs: Math.max(0, Math.round(performance.now() - startedAt)) }));
    };
    response.once('finish', () => record('finished'));
    response.once('close', () => record(response.writableFinished ? 'finished' : 'closed'));
    return (details: UiProxyTraceEvent) => {
      console.log('Native UI HTTP ' + JSON.stringify({ sequence, event: 'proxy', method, route, ...details,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)) }));
    };
  }

  async function stop() {
    if (stopped) return;
    stopped = true;
    if (gateway) await close(gateway);
    if (uiDiagnosticsStarted) console.log('Native UI HTTP summary ' + JSON.stringify({ requests: uiRequests, responses: uiResponses, omittedRequests: Math.max(0, uiRequestSequence - uiRequestLimit) }));
    if (api) await close(api);
    await runtime?.close();
    try {
      if (roleCreated) await admin.transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(21461, 1)');
        await client.query(`DROP OWNED BY "${role}"`);
        await client.query(`DROP ROLE "${role}"`);
      });
    } finally { await admin.close(); }
  }

  async function saveResult(result: NativeSmokeResult) {
    const temporaryPath = `${resultPath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    await rename(temporaryPath, resultPath);
  }

  async function verifyServerRecords(): Promise<NonNullable<NativeSmokeResult['serverVerification']>> {
    const fixture = await admin.query<{ garage_id: string }>(
      'SELECT m.garage_id FROM public.users u JOIN public.garage_memberships m ON m.user_id = u.id WHERE u.email = $1',
      [`native-smoke-${platform}@example.test`],
    );
    if (fixture.rows.length !== 1) throw new Error('fixture_scope');
    const garageId = fixture.rows[0]!.garage_id;
    const customers = await admin.query<{ id: string }>('SELECT id FROM public.customers WHERE garage_id = $1', [garageId]);
    const vehicles = await admin.query<{ id: string; customer_id: string; notes: string; version: number }>('SELECT id, customer_id, notes, version FROM public.vehicles WHERE garage_id = $1', [garageId]);
    const jobs = await admin.query<{ id: string; vehicle_id: string }>('SELECT id, vehicle_id FROM public.jobs WHERE garage_id = $1', [garageId]);
    const receipts = await admin.query('SELECT operation_id FROM public.operation_receipts WHERE garage_id = $1', [garageId]);
    const events = await admin.query("SELECT id FROM public.audit_events WHERE garage_id = $1 AND action = 'customers.created'", [garageId]);
    const vehicleEvents = await admin.query("SELECT id FROM public.audit_events WHERE garage_id = $1 AND action = 'vehicles.updated'", [garageId]);
    const diagnostics = await admin.query<{ vehicle_id: string; job_id: string; source: string; capture_source: string; profile: string; outcome: string; query_count: number }>("SELECT vehicle_id, job_id, source, result->>'source' AS capture_source, result->>'profile' AS profile, result->>'outcome' AS outcome, jsonb_array_length(result->'queries') AS query_count FROM public.diagnostic_sessions WHERE garage_id = $1", [garageId]);
    const verification = {
      customers: customers.rows.length, vehicles: vehicles.rows.length, jobs: jobs.rows.length,
      receipts: receipts.rows.length, customerEvents: events.rows.length,
      noteVerified: vehicles.rows[0]?.notes === 'Fictional queued native note' && Number(vehicles.rows[0]?.version) === 2 && vehicleEvents.rows.length === 1,
      linked: customers.rows.length === 1 && vehicles.rows[0]?.customer_id === customers.rows[0]?.id && jobs.rows[0]?.vehicle_id === vehicles.rows[0]?.id,
      diagnostics: diagnostics.rows.length,
      fixtureDiagnosticsOnly: diagnostics.rows.length === 1 && diagnostics.rows[0]?.source === 'simulation' && diagnostics.rows[0]?.capture_source === 'fixture' && diagnostics.rows[0]?.profile === 'obd-can-v1' && diagnostics.rows[0]?.outcome === 'complete' && diagnostics.rows[0]?.query_count === 13,
      diagnosticLinked: diagnostics.rows[0]?.vehicle_id === vehicles.rows[0]?.id && diagnostics.rows[0]?.job_id === jobs.rows[0]?.id,
    };
    if (verification.customers !== 1 || verification.vehicles !== 1 || verification.jobs !== 1
      || verification.receipts !== 5 || verification.customerEvents !== 1 || !verification.noteVerified || !verification.linked || verification.diagnostics !== 1 || !verification.fixtureDiagnosticsOnly || !verification.diagnosticLinked) throw new Error('fixture_relationships');
    return verification;
  }

  try {
    await runMigrations(admin);
    const statement = await admin.query<{ statement: string }>(
      "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', $1::text, $2::text) AS statement", [role, password],
    );
    await admin.query(statement.rows[0]!.statement); roleCreated = true;
    await grantRuntimePrivileges(admin, role);
    const runtimeUrl = new URL(databaseUrl.href); runtimeUrl.username = role; runtimeUrl.password = password;
    runtime = new Database(runtimeUrl.href);
    await runtime.assertRuntimeRole();
    api = createApiServer({ database: runtime, registrationEnabled: true, allowDiagnosticFixtures: true, allowedOrigins: ['http://127.0.0.1:5173'],
      onUnexpectedError: () => { console.error('Native fixture API encountered an unexpected error.'); } });
    await listen(api, 4101);
    gateway = createServer(async (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const proxyTrace = traceNativeUiRequest(request.method, request.url, response);
      if (request.url === '/native-smoke/health') { response.end('ready'); return; }
      if (request.url === '/native-smoke/result') {
        response.setHeader('Content-Type', 'application/json');
        if (request.method !== 'POST' || terminal) { response.writeHead(409).end('{}'); return; }
        try {
          let body = '';
          for await (const chunk of request) { body += String(chunk); if (body.length > 16_384) throw new Error('result_size'); }
          const value = JSON.parse(body) as NativeSmokeResult;
          if (!value || typeof value !== 'object' || Object.keys(value).some(key => !['platform', 'stage', 'status', 'checks', 'errorCode'].includes(key))
            || value.platform !== platform || !['restart-ready', 'diagnostic-restart-ready', 'complete'].includes(value.stage)
            || !['waiting', 'pass', 'fail'].includes(value.status) || !Array.isArray(value.checks) || value.checks.length > 100
            || value.checks.some(check => typeof check !== 'string' || check.length > 200)
            || value.errorCode !== undefined && (typeof value.errorCode !== 'string' || !/^[a-z0-9_]{1,100}$/.test(value.errorCode))) throw new Error('invalid_result');
          if (value.stage === 'restart-ready' && value.status === 'waiting' && !restartReady) {
            restartReady = true;
          } else if (value.stage === 'diagnostic-restart-ready' && value.status === 'waiting' && restartReady && !diagnosticRestartReady) {
            diagnosticRestartReady = true;
          } else if (value.stage === 'complete' && value.status === 'pass' && diagnosticRestartReady) {
            value.serverVerification = await verifyServerRecords(); terminal = true; nativeAccepted = true;
          } else if (value.stage === 'complete' && value.status === 'fail') { terminal = true; }
          else throw new Error('invalid_stage');
          await saveResult(value);
          response.end('{"ok":true}');
        } catch {
          terminal = true;
          await saveResult({ platform, stage: 'complete', status: 'fail', checks: [], errorCode: 'native_server_verification_failed' });
          response.writeHead(422).end('{"ok":false}');
        }
        return;
      }
      const upstream = proxyRequest({ hostname: '127.0.0.1', port: 4101, method: request.method, path: request.url, headers: request.headers }, incoming => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers); incoming.pipe(response);
      });
      upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
      if (proxyTrace) traceUiProxyExchange(request, upstream, proxyTrace);
      request.on('aborted', () => upstream.destroy());
      request.pipe(upstream);
    });
    await listen(gateway, 4100);
    return { resultPath, stop, beginNativeUiDiagnostics, verifyNativeUi: async () => {
      const rows = await admin.query<{ records: string; events: string }>(`
        SELECT count(DISTINCT c.id)::text AS records, count(DISTINCT a.id)::text AS events
        FROM public.customers c
        JOIN public.garage_memberships m ON m.garage_id = c.garage_id
        JOIN public.users u ON u.id = m.user_id
        LEFT JOIN public.audit_events a ON a.garage_id = c.garage_id AND a.entity_id = c.id AND a.action = 'customers.created'
        WHERE u.email = $1 AND c.display_name = 'Native UI customer'
      `, [`native-smoke-${platform}@example.test`]);
      if (rows.rows[0]?.records !== '1' || rows.rows[0]?.events !== '1') throw new Error('Native UI customer was not saved exactly once.');
      return { customerCreatedThroughUi: true, customerCreateEvents: 1 };
    } };
  } catch (error) { await stop(); throw error; }
}
