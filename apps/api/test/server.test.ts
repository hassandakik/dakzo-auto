import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApiServer } from '../src/server.ts';

test('API identifies simulation and provides no real coding endpoint', async (t) => {
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const healthResponse = await fetch(`${base}/health`);
  assert.equal(healthResponse.status, 200);
  const health = await healthResponse.json() as Record<string, unknown>;
  assert.equal(health.realVehicleCommands, false);
  assert.equal(health.synchronizationImplemented, false);
  const catalogResponse = await fetch(`${base}/api/v1/capabilities`);
  const catalog = await catalogResponse.json() as { verifiedVehicleConfigurations: unknown[]; diagnostics: { softwareImplemented: boolean; physicalQualification: string; physicallyQualifiedConfigurations: unknown[]; serverVehicleWrites: boolean } };
  assert.deepEqual(catalog.verifiedVehicleConfigurations, []);
  assert.equal(catalog.diagnostics.softwareImplemented, true);
  assert.equal(catalog.diagnostics.physicalQualification, 'pending');
  assert.deepEqual(catalog.diagnostics.physicallyQualifiedConfigurations, []);
  assert.equal(catalog.diagnostics.serverVehicleWrites, false);
  const scanResponse = await fetch(`${base}/api/v1/demo/scan`, { method: 'POST' });
  assert.equal(scanResponse.status, 200);
  const scan = await scanResponse.json() as Record<string, unknown>;
  assert.equal(scan.source, 'simulation');
  const writeResponse = await fetch(`${base}/api/v1/coding`, { method: 'POST' });
  assert.equal(writeResponse.status, 404);
});

test('account routes report an unavailable database without exposing connection details', async (t) => {
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const path of ['/api/v1/auth/session', '/api/v1/garages']) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: { code: 'database_unavailable', message: 'Garage accounts need a configured database.' } });
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});
