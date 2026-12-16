import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeObdCapture } from '@dakzo/core';
import type { MobileState } from '../src/mobile-controller.ts';
import { createNativeDiagnosticFixture } from '../src/native-smoke/diagnostics-fixture.ts';
import { runObdCapture } from '../src/diagnostics/engine.ts';
import { capture } from '../../../packages/core/tests/obd-fixtures.ts';

test('native CI fixture traverses the production serial framing, exclusive lease and bounded engine', async () => {
  const prior = process.env.EXPO_PUBLIC_NATIVE_SMOKE; process.env.EXPO_PUBLIC_NATIVE_SMOKE = '1';
  const userId = '11111111-1111-4111-8111-111111111111'; const garageId = '22222222-2222-4222-8222-222222222222';
  const state: MobileState = { phase: 'offline', origin: 'https://fixture.example.test', locale: 'en', selectedGarageId: garageId, snapshot: null, drafts: [], verifiedAt: null, busy: null, notice: null,
    session: { registrationEnabled: false, expiresAt: new Date(Date.now() + 60_000).toISOString(), user: { id: userId, email: 'fixture@example.test', displayName: 'Fixture technician', locale: 'en' }, garages: [{ id: garageId, name: 'Fixture', currency: 'USD', role: 'technician', permissions: ['diagnostics:read', 'diagnostics:run'] }] } };
  const fixture = createNativeDiagnosticFixture({ getState: () => state, subscribe: () => () => {} });
  try {
    assert.equal(fixture.stats.connections, 0);
    await fixture.connect();
    const initial = { ...capture([]), outcome: 'running' as const, endedAt: null, adapter: fixture.adapter.getState().identity! };
    const checkpoints: number[] = [];
    const result = await fixture.adapter.runDiagnostic(session => runObdCapture(session, initial, { checkpoint: async value => { checkpoints.push(value.queries.length); } }));
    assert.equal(result.outcome, 'complete'); assert.equal(result.source, 'fixture');
    assert.equal(result.queries.length, 13); assert.equal(fixture.stats.vehicleCommands, 13);
    assert.deepEqual(checkpoints, Array.from({ length: 13 }, (_, index) => index + 1));
    const summary = summarizeObdCapture(result);
    assert.deepEqual(summary.ecus[0]?.faults.map(fault => fault.code), ['P0171']);
    assert.equal(summary.ecus[0]?.freezeFrame.readings[0]?.value, 850);
    assert.equal(summary.coverage.qualifiedVehicleConfigurations, 0);
    await fixture.adapter.disconnect(); assert.equal(fixture.stats.vehicleCommands, 13);
  } finally {
    await fixture.adapter.dispose();
    if (prior === undefined) delete process.env.EXPO_PUBLIC_NATIVE_SMOKE; else process.env.EXPO_PUBLIC_NATIVE_SMOKE = prior;
  }
});
