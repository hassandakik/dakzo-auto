import test from 'node:test';
import assert from 'node:assert/strict';
import type { AdapterIdentity, AdapterPhase, AdapterState } from '../src/adapter/contracts.ts';
import { adapterUi, displayAdapterText } from '../src/adapter/adapter-ui.ts';
import { adapterCopy, adapterIssueText, adapterPhaseText, adapterRadioText, adapterText } from '../src/adapter/adapter-i18n.ts';

const identity: AdapterIdentity = { model: 'OBDLink CX', manufacturer: 'OBD Solutions', firmware: '5.10.0', bluetoothFirmware: '2.0.0', chip: 'STN2310', hardwareRevision: '1.0', elmCompatibility: 'ELM327 v1.4b' };
const idle: AdapterState = { phase: 'idle', radio: 'unknown', candidates: [], selected: null, identity: null, issue: null, connectedAt: null, access: true, foreground: true };
const selected = { id: 'test-device-01', name: 'OBDLink CX', rssi: -55 };

test('adapter actions require current access and foreground, while disconnect remains available', () => {
  for (const access of [false, true]) for (const foreground of [false, true]) {
    if (access && foreground) continue;
    const state = { ...idle, access, foreground, selected, phase: 'ready' as const, identity };
    const ui = adapterUi(state);
    assert.equal(ui.canScan, false);
    assert.equal(ui.canConnect, false);
    assert.equal(ui.canReconnect, false);
    assert.equal(ui.canDisconnect, true);
    assert.equal(ui.ready, false);
  }
});

test('adapter attempts cannot overlap and each active attempt can be cancelled', () => {
  for (const phase of ['preparing', 'connecting', 'identifying'] as const) {
    const ui = adapterUi({ ...idle, phase, selected });
    assert.equal(ui.canScan, false, phase);
    assert.equal(ui.canConnect, false, phase);
    assert.equal(ui.canReconnect, false, phase);
    assert.equal(ui.canCancel, true, phase);
  }
  const cleanup = adapterUi({ ...idle, phase: 'disconnecting', selected });
  assert.equal(cleanup.canCancel, false);
  assert.equal(cleanup.canScan, false);
  assert.equal(cleanup.canDisconnect, false);
  const scanning = adapterUi({ ...idle, phase: 'scanning', radio: 'on', candidates: [selected] });
  assert.equal(scanning.canConnect, true, 'selecting a candidate stops the scan before connecting');
  assert.equal(scanning.canCancel, true);
  assert.equal(scanning.canScan, false);
});

test('readiness needs an identified live adapter and hides stale identities after disconnect', () => {
  assert.equal(adapterUi({ ...idle, phase: 'ready', radio: 'on', selected, identity }).ready, true);
  assert.equal(adapterUi({ ...idle, phase: 'ready', selected }).ready, false);
  assert.equal(adapterUi({ ...idle, phase: 'disconnected', selected, identity }).ready, false);
  assert.equal(adapterUi({ ...idle, phase: 'ready', selected, identity, radio: 'off' }).ready, false);
  const ready = adapterUi({ ...idle, phase: 'ready', radio: 'on', selected, identity });
  assert.equal(ready.canScan, false);
  assert.equal(ready.canConnect, false);
  assert.equal(ready.canReconnect, false);
  assert.equal(ready.canDisconnect, true);
});

test('disconnected adapters offer manual reconnect while unavailable radios and rejected identities do not', () => {
  const disconnected = { ...idle, phase: 'disconnected' as const, radio: 'on' as const, selected, issue: 'connection_lost' as const };
  assert.equal(adapterUi(disconnected).canReconnect, true);
  assert.equal(adapterUi({ ...disconnected, radio: 'off' }).canReconnect, false);
  assert.equal(adapterUi({ ...disconnected, issue: 'unsupported_adapter' }).canReconnect, false);
  assert.equal(adapterUi({ ...disconnected, issue: 'identity_invalid' }).canReconnect, false);
  assert.equal(adapterUi({ ...disconnected, issue: 'cleanup_failed' }).canReconnect, false);
  assert.equal(adapterUi({ ...disconnected, issue: 'cleanup_failed' }).canDisconnect, false);
  assert.equal(adapterUi({ ...disconnected, issue: 'cleanup_failed' }).canScan, false);
  assert.equal(adapterUi({ ...idle, radio: 'unsupported' }).canScan, true, 'explicit retry may recheck a changed OS state');
});

test('an empty-result message requires an actual finished scan without a different failure', () => {
  assert.equal(adapterUi(idle, false).emptyScan, false);
  assert.equal(adapterUi(idle, true).emptyScan, true);
  assert.equal(adapterUi({ ...idle, phase: 'scanning' }, true).emptyScan, false);
  assert.equal(adapterUi({ ...idle, phase: 'error', issue: 'permission_denied' }, true).emptyScan, false);
  assert.equal(adapterUi({ ...idle, candidates: [selected] }, true).emptyScan, false);
  assert.equal(adapterUi({ ...idle, access: false }, true).emptyScan, false);
});

test('adapter text preserves readable identifiers and removes invisible controls or oversized names', () => {
  assert.equal(displayAdapterText(' OBDLink\u202e CX\u0000\n'), 'OBDLink CX');
  assert.equal(displayAdapterText('STN2310 v5.10.0'), 'STN2310 v5.10.0');
  assert.equal(displayAdapterText(null), '—');
  assert.equal(displayAdapterText('\u200f\u202e'), '—');
  assert.equal(displayAdapterText('a'.repeat(120)).length, 80);
});

test('every adapter state and bounded issue has readable English, French and Arabic copy', () => {
  const phases: AdapterPhase[] = ['idle', 'preparing', 'scanning', 'connecting', 'identifying', 'ready', 'disconnecting', 'disconnected', 'error'];
  const issues = ['permission_denied', 'bluetooth_off', 'bluetooth_unsupported', 'bluetooth_unavailable', 'location_unavailable', 'scan_failed', 'connect_failed', 'connect_timeout', 'unsupported_adapter', 'identity_invalid', 'service_missing', 'notification_failed', 'command_timeout', 'command_failed', 'invalid_response', 'response_overflow', 'connection_lost', 'cancelled', 'access_required', 'backgrounded', 'cleanup_failed'] as const;
  for (const locale of ['en', 'fr', 'ar'] as const) {
    for (const key of Object.keys(adapterCopy) as (keyof typeof adapterCopy)[]) assert.ok(adapterText(locale, key).trim().length > 0, locale + ':' + key);
    for (const phase of phases) assert.ok(adapterPhaseText(locale, phase).trim().length > 0);
    for (const radio of ['unknown', 'resetting', 'unsupported', 'unauthorized', 'off', 'on'] as const) assert.ok(adapterRadioText(locale, radio).trim().length > 0);
    for (const issue of issues) assert.ok(adapterIssueText(locale, issue).trim().length > 0);
  }
});
