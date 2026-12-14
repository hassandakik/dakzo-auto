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
  const catalog = await catalogResponse.json() as { verifiedVehicleConfigurations: unknown[] };
  assert.deepEqual(catalog.verifiedVehicleConfigurations, []);
  const scanResponse = await fetch(`${base}/api/v1/demo/scan`, { method: 'POST' });
  assert.equal(scanResponse.status, 200);
  const scan = await scanResponse.json() as Record<string, unknown>;
  assert.equal(scan.source, 'simulation');
  const writeResponse = await fetch(`${base}/api/v1/coding`, { method: 'POST' });
  assert.equal(writeResponse.status, 404);
});
