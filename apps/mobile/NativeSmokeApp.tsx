import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import NativeApp from './NativeApp';
import App from './App';
import { MobileApi, normalizeServerOrigin, type MobileFetch } from './src/mobile-api.ts';
import { MobileApiError, failureCode } from './src/errors.ts';
import { createNativeController, NativeStoreFactory, NativeVault, nativeFetch, verifyNativeVaultAndCipher } from './src/native-runtime.ts';
import { verifyNativeBleModule } from './src/adapter/native-ble.ts';
import { DiagnosticsController } from './src/diagnostics/controller.ts';
import { createNativeDiagnosticFixture } from './src/native-smoke/diagnostics-fixture.ts';
import { summarizeObdCapture } from '@dakzo/core';

type Checkpoint = { stage: 'restart-ready'; platform: string; origin: string; garageId: string; userId: string; customerDraftId: string; vehicleDraftId: string; jobDraftId: string; operationId: string; preparedBody: string; checks: string[] };
type CompleteCheckpoint = { stage: 'complete'; platform: string; origin: string; checks: string[] };
type DiagnosticCheckpoint = { stage: 'diagnostic-restart-ready'; platform: string; origin: string; garageId: string; userId: string; captureId: string; operationId: string; captureJson: string; checks: string[] };
type Result = { platform: string; stage: 'restart-ready' | 'diagnostic-restart-ready' | 'complete'; status: 'waiting' | 'pass' | 'fail'; checks: string[]; errorCode?: string };
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const checkpointKey = 'dakzo.mobile.smoke.process-checkpoint';
function expect(condition: unknown, code: string): asserts condition { if (!condition) throw new MobileApiError('native_' + code); }
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);

/** Fixture-only acceptance entry. The separate smoke bundle ID and explicit flag are required. */
export default function NativeSmokeApp() {
  if (process.env.EXPO_PUBLIC_NATIVE_SMOKE !== '1') return <App />;
  return <NativeAcceptance />;
}

function NativeAcceptance() {
  const [transport] = useState(() => ({ offline: false, dropCustomerResponse: false, dropDiagnosticResponse: false, mutations: 0, diagnosticBodies: [] as string[] }));
  const [origin] = useState(() => {
    const value = normalizeServerOrigin(process.env.EXPO_PUBLIC_API_URL ?? '', true);
    // The fixture cannot be redirected to a real garage service.
    expect(value === 'http://127.0.0.1:4100', 'fixture_origin'); return value;
  });
  const [fetcher] = useState<MobileFetch>(() => async (url: string, request: Parameters<MobileFetch>[1]) => {
    if (transport.offline) throw new Error('Fictional native offline exercise');
    const mutation = request.method !== 'GET' && /\/workshop\//.test(url);
    if (mutation) transport.mutations++;
    if (request.method === 'POST' && /\/diagnostics$/.test(url)) transport.diagnosticBodies.push(request.body ?? '');
    const response = await nativeFetch(url, request);
    if (transport.dropCustomerResponse && request.method === 'POST' && /\/workshop\/customers$/.test(url) && response.ok) {
      // Wait for the real committed reply, then lose only its delivery to the controller.
      await response.json(); transport.dropCustomerResponse = false;
      throw new Error('Fictional native response lost after commit');
    }
    if (transport.dropDiagnosticResponse && request.method === 'POST' && /\/diagnostics$/.test(url) && response.ok) {
      await response.json(); transport.dropDiagnosticResponse = false;
      throw new Error('Fictional diagnostic response lost after commit');
    }
    return response;
  });
  const [controller] = useState(() => createNativeController({ defaultOrigin: origin, allowDevelopmentHttp: true, apiFactory: address => new MobileApi(address, fetcher, undefined, true) }));
  const [fixture] = useState(() => createNativeDiagnosticFixture(controller));
  const [diagnostics] = useState(() => new DiagnosticsController({ mobile: controller, adapter: fixture.adapter, randomUUID: () => Crypto.randomUUID(), source: 'fixture' }));
  const [display, setDisplay] = useState<Pick<Result, 'stage' | 'checks'> & { status: string; errorCode?: string }>({ stage: 'complete', status: 'running', checks: [] });
  const running = useRef(false);

  useEffect(() => {
    if (running.current) return;
    running.current = true;
    const platform = Platform.OS;
    const checks: string[] = [];
    const report = async (result: Result) => {
      setDisplay(result);
      const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 20_000);
      try {
        const response = await nativeFetch(origin + '/native-smoke/result', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(result), credentials: 'omit', redirect: 'error', cache: 'no-store', signal: abort.signal });
        expect(response.ok, 'result_receiver');
      } finally { clearTimeout(timer); }
    };
    const checkpoint = async (): Promise<Checkpoint | DiagnosticCheckpoint | CompleteCheckpoint | null> => {
      const raw = await SecureStore.getItemAsync(checkpointKey, options);
      if (!raw) return null;
      const value = JSON.parse(raw) as Checkpoint | DiagnosticCheckpoint | CompleteCheckpoint;
      expect(value && value.platform === platform && value.origin === origin && Array.isArray(value.checks) && value.checks.every(check => typeof check === 'string') && ['restart-ready', 'diagnostic-restart-ready', 'complete'].includes(value.stage), 'checkpoint_invalid');
      if (value.stage === 'restart-ready') expect([value.garageId, value.userId, value.customerDraftId, value.vehicleDraftId, value.jobDraftId, value.operationId].every(identifier) && typeof value.preparedBody === 'string', 'checkpoint_invalid');
      if (value.stage === 'diagnostic-restart-ready') expect([value.garageId, value.userId, value.captureId, value.operationId].every(identifier) && typeof value.captureJson === 'string', 'checkpoint_invalid');
      return value;
    };
    const exercise = async () => {
      expect(platform === 'android' || platform === 'ios', 'platform_required');
      const saved = await checkpoint();
      if (saved?.stage === 'complete') {
        // A later launch opens the normal UI against the same disposable service.
        await controller.start(); setDisplay({ stage: 'complete', status: 'pass', checks: saved.checks }); return;
      }
      const vault = new NativeVault();
      if (!saved) {
        // This proves the real compiled BLE bridge can be invoked. Emulators do
        // not establish pairing, radio transport or physical-adapter support.
        checks.push(...await verifyNativeBleModule());
        checks.push(...await verifyNativeVaultAndCipher());
        await controller.start();
        expect(controller.getState().origin === origin, 'controller_origin');
        expect(!controller.getState().session?.user, 'clean_fixture_required');
        await controller.register({ email: `native-smoke-${platform}@example.test`, password: 'Fictional-native-smoke-password-2026', displayName: 'Native Smoke Technician', locale: 'en', garageName: 'Native Smoke ' + platform });
        const state = controller.getState(); const garageId = state.selectedGarageId; const userId = state.session?.user?.id;
        expect(state.phase === 'online' && garageId && userId && state.snapshot?.customers.length === 0, 'native_authentication');
        expect(await vault.readCredential(origin), 'credential_persistence');
        expect(await vault.readCredential('https://different.example.test') === null, 'credential_origin_scope');
        checks.push('Native bearer sign-in and origin-scoped SecureStore credential');

        transport.offline = true; await controller.workOffline();
        const customer = await controller.saveDraft({ garageId, entity: 'customers', kind: 'create', values: { displayName: 'Native fixture customer', email: null, phone: null, notes: 'Fictional offline record · Atelier · ورشة' } });
        await controller.queueAutomaticDraft(customer.id);
        expect(controller.getState().drafts.find(draft => draft.id === customer.id)?.state === 'ready', 'customer_queue_ready');
        const vehicle = await controller.saveDraft({ garageId, entity: 'vehicles', kind: 'create', values: { customerId: customer.localId!, make: 'Volkswagen', model: 'Golf', modelYear: 2016, vin: null, registrationNumber: null, notes: 'Fictional fixture vehicle' } });
        const job = await controller.saveDraft({ garageId, entity: 'jobs', kind: 'create', values: { vehicleId: vehicle.localId!, assignedUserId: null, complaint: 'Fictional fixture concern', notes: 'Saved offline on the native device' } });
        expect(controller.getState().phase === 'offline' && controller.getState().drafts.length === 3 && Number(transport.mutations) === 0, 'offline_linked_drafts');
        checks.push('Encrypted offline customer, vehicle and job drafts retain linked local references');
        let blocked = false;
        try { await controller.configure('http://127.0.0.1:4102'); } catch (error) { blocked = failureCode(error) === 'sign_out_first'; }
        expect(blocked && controller.getState().origin === origin, 'origin_change_guard');
        blocked = false;
        try { await controller.selectGarage(Crypto.randomUUID()); } catch (error) { blocked = failureCode(error) === 'garage_forbidden'; }
        expect(blocked && controller.getState().selectedGarageId === garageId, 'garage_scope_guard');
        checks.push('Signed-in server changes and unrelated garage access are blocked');

        transport.offline = false; await controller.refresh();
        expect(controller.getState().snapshot?.customers.length === 0 && Number(transport.mutations) === 0 && controller.getState().drafts.length === 3, 'no_automatic_replay');
        checks.push('Reconnect refreshes records without uploading device drafts');
        transport.dropCustomerResponse = true;
        await controller.syncPendingDraft();
        const uncertain = controller.getState().drafts.find(draft => draft.id === customer.id);
        expect(uncertain?.state === 'uncertain' && uncertain.prepared && Number(transport.mutations) === 1, 'uncertain_operation_frozen');
        checks.push('Real committed response loss preserves the exact uncertain operation');
        const data: Checkpoint = { stage: 'restart-ready', platform, origin, garageId, userId, customerDraftId: customer.id, vehicleDraftId: vehicle.id, jobDraftId: job.id, operationId: uncertain.operationId, preparedBody: JSON.stringify(uncertain.prepared.body), checks };
        await SecureStore.setItemAsync(checkpointKey, JSON.stringify(data), options);
        expect((await checkpoint())?.stage === 'restart-ready', 'restart_checkpoint');
        await report({ platform, stage: 'restart-ready', status: 'waiting', checks });
        // Only the external runner can progress now by terminating and relaunching this process.
        return;
      }

      checks.push(...saved.checks);
      if (saved.stage === 'restart-ready') {
      transport.offline = true;
      await controller.start();
      const restored = controller.getState();
      expect(restored.phase === 'offline' && restored.session?.user?.id === saved.userId && restored.selectedGarageId === saved.garageId && restored.drafts.length === 3 && restored.snapshot?.customers.length === 0, 'process_restore');
      const pending = restored.drafts.find(draft => draft.id === saved.customerDraftId);
      expect(pending?.state === 'uncertain' && pending.operationId === saved.operationId && JSON.stringify(pending.prepared?.body) === saved.preparedBody, 'process_operation_identity');
      expect(Number(transport.mutations) === 0 && await vault.readCredential(origin), 'restart_secure_store');
      checks.push('OS process restart restores SecureStore sign-in and encrypted records without internet');
      checks.push('Uncertain operation identity and frozen request survive OS process restart');

      transport.offline = false; await controller.refresh();
      expect(controller.getState().snapshot?.customers.length === 1 && controller.getState().snapshot?.vehicles.length === 0 && Number(transport.mutations) === 0, 'restart_no_auto_send');
      await controller.syncPendingDraft();
      const first = controller.getState().drafts.find(draft => draft.id === saved.customerDraftId)?.result;
      expect(first?.replayed === true && first.entity === 'customers', 'idempotent_retry');
      const afterReplay = controller.getState();
      expect(afterReplay.snapshot?.vehicles.length === 0 && afterReplay.snapshot.jobs.length === 0 &&
        afterReplay.drafts.find(draft => draft.id === saved.vehicleDraftId)?.state === 'local' &&
        afterReplay.drafts.find(draft => draft.id === saved.jobDraftId)?.state === 'local',
      'reconnect_does_not_send_unqueued_records');
      const second = await controller.sendDraft(saved.vehicleDraftId);
      expect(second?.entity === 'vehicles', 'linked_vehicle_send');
      const third = await controller.sendDraft(saved.jobDraftId);
      expect(third?.entity === 'jobs', 'linked_job_send');
      const complete = controller.getState(); const snapshot = complete.snapshot;
      expect(snapshot && snapshot.customers.length === 1 && snapshot.vehicles.length === 1 && snapshot.jobs.length === 1 && snapshot.vehicles[0]!.customerId === snapshot.customers[0]!.id && snapshot.jobs[0]!.vehicleId === snapshot.vehicles[0]!.id && complete.drafts.every(draft => draft.state === 'applied'), 'linked_server_records');
      checks.push('Reconnect retry confirms one queued customer; linked vehicle and job drafts still require explicit send');
      await controller.workOffline();
      expect(controller.getState().snapshot?.jobs[0]?.id === third.id, 'saved_record_read');
      checks.push('Confirmed garage records remain readable in native offline mode');
      const storedVehicle = snapshot.vehicles[0]!;
      const note = await controller.saveDraft({ garageId: saved.garageId, entity: 'vehicles', kind: 'update',
        recordId: storedVehicle.id, baseVersion: storedVehicle.version, values: { notes: 'Fictional queued native note' } });
      await controller.queueAutomaticDraft(note.id);
      const beforeNote = Number(transport.mutations);
      await controller.syncPendingDraft();
      expect(Number(transport.mutations) === beforeNote, 'manual_offline_pauses_note_sync');
      await controller.refresh();
      await controller.syncPendingDraft();
      const noted = controller.getState().snapshot?.vehicles[0];
      expect(noted?.notes === 'Fictional queued native note' && noted.version === storedVehicle.version + 1 &&
        noted.customerId === storedVehicle.customerId && noted.make === storedVehicle.make &&
        Number(transport.mutations) === beforeNote + 1, 'vehicle_note_resumes_once');
      await controller.workOffline();
      checks.push('Notes-only draft stays queued in manual offline mode and syncs once after reconnect');

      await fixture.connect(); await diagnostics.reload();
      diagnostics.selectVehicle(snapshot.vehicles[0]!.id); diagnostics.selectJob(snapshot.jobs[0]!.id);
      await diagnostics.capture();
      const diagnostic = diagnostics.getState().records[0];
      expect(diagnostic?.capture.outcome === 'complete' && diagnostic.capture.source === 'fixture' && diagnostic.capture.queries.length === 13 && fixture.stats.vehicleCommands === 13, 'fixture_diagnostic_engine');
      const summary = summarizeObdCapture(diagnostic.capture);
      expect(summary.ecus[0]?.faults[0]?.code === 'P0171' && summary.ecus[0]?.freezeFrame.status === 'available' && summary.coverage.qualifiedVehicleConfigurations === 0, 'fixture_diagnostic_decode');
      checks.push('Fixture OBD responses run through the guarded native command channel and decoder');
      expect(diagnostic.uploadState === 'local' && transport.diagnosticBodies.length === 0, 'diagnostic_explicit_upload');
      checks.push('Completed fixture capture is saved encrypted before data upload');
      await fixture.adapter.disconnect();
      await SecureStore.setItemAsync(checkpointKey, JSON.stringify({ stage: 'diagnostic-restart-ready', platform, origin, garageId: saved.garageId, userId: saved.userId, captureId: diagnostic.capture.id, operationId: diagnostic.operationId, captureJson: JSON.stringify(diagnostic.capture), checks } satisfies DiagnosticCheckpoint), options);
      await report({ platform, stage: 'diagnostic-restart-ready', status: 'waiting', checks });
      return;
      }

      transport.offline = true; await controller.start(); await diagnostics.reload();
      const restoredDiagnostic = diagnostics.getState().records.find(record => record.capture.id === saved.captureId);
      expect(controller.getState().phase === 'offline' && restoredDiagnostic?.operationId === saved.operationId && JSON.stringify(restoredDiagnostic.capture) === saved.captureJson && fixture.stats.vehicleCommands === 0, 'diagnostic_process_restore');
      checks.push('OS restart restores fixture diagnostic evidence without replaying vehicle commands');
      transport.offline = false; await controller.refresh(); await diagnostics.reload();
      expect(transport.diagnosticBodies.length === 0, 'diagnostic_no_auto_upload');
      transport.dropDiagnosticResponse = true; await diagnostics.upload(saved.captureId);
      const uncertainDiagnostic = diagnostics.getState().records.find(record => record.capture.id === saved.captureId);
      expect(uncertainDiagnostic?.uploadState === 'uncertain' && uncertainDiagnostic.operationId === saved.operationId && Number(transport.diagnosticBodies.length) === 1, 'diagnostic_uncertain_upload');
      checks.push('Diagnostic upload reply loss retains the stable operation and immutable capture');
      await diagnostics.upload(saved.captureId);
      const sentDiagnostic = diagnostics.getState().records.find(record => record.capture.id === saved.captureId);
      expect(sentDiagnostic?.uploadState === 'sent' && sentDiagnostic.serverSession?.id === saved.captureId && Number(transport.diagnosticBodies.length) === 2 && transport.diagnosticBodies[0] === transport.diagnosticBodies[1] && fixture.stats.vehicleCommands === 0, 'diagnostic_explicit_retry');
      checks.push('Explicit diagnostic retry stores one shared fixture result without vehicle commands');

      const wrongIdentity = { origin, userId: Crypto.randomUUID() }; const stores = new NativeStoreFactory();
      const isolated = await stores.open(wrongIdentity);
      try { expect(await isolated.readAccount() === null, 'account_isolation'); }
      finally { await isolated.close(); await stores.forget(wrongIdentity); }
      const credential = await vault.readCredential(origin); expect(credential, 'restored_credential_missing');
      const expired = createNativeController({ defaultOrigin: origin, allowDevelopmentHttp: true, now: () => Date.parse(credential.expiresAt) + 1, apiFactory: address => new MobileApi(address, fetcher, undefined, true) });
      try { await expired.start(); expect(expired.getState().phase === 'locked' && !expired.getState().snapshot && !expired.getState().drafts.length, 'expired_native_cache'); }
      finally { await expired.dispose(); }
      checks.push('Different account storage is isolated and the known session expiry locks native records');

      await controller.signOut();
      expect(await vault.readCredential(origin) === null && !controller.getState().session?.user && controller.getState().drafts.length === 0, 'native_signout_cleanup');
      const removed = await stores.open({ origin, userId: saved.userId });
      try { expect(await removed.readAccount() === null, 'native_database_cleanup'); }
      finally { await removed.close(); await stores.forget({ origin, userId: saved.userId }); }
      checks.push('Remote sign-out removes the native credential and clears cached authorization and records');
      await controller.setLocale('fr');
      expect(controller.getState().locale === 'fr', 'french_locale_after_signout');
      expect((await vault.readPreferences()).locale === 'fr', 'french_locale_persistence_after_signout');
      await controller.setLocale('en');
      expect(controller.getState().locale === 'en', 'english_locale_after_signout');
      expect((await vault.readPreferences()).locale === 'en', 'english_locale_persistence_after_signout');
      checks.push('Native locale selection updates and persists after sign-out');
      await SecureStore.setItemAsync(checkpointKey, JSON.stringify({ stage: 'complete', platform, origin, checks } satisfies CompleteCheckpoint), options);
      await report({ platform, stage: 'complete', status: 'pass', checks });
    };
    void exercise().catch(async error => {
      const result: Result = { platform, stage: 'complete', status: 'fail', checks, errorCode: failureCode(error) };
      setDisplay(result);
      try { await report(result); } catch { /* Visible status remains a failure if the result receiver is unreachable. */ }
    });
  }, [controller, diagnostics, fixture, origin, transport]);

  return <View style={styles.full}><NativeApp controller={controller} adapterController={fixture.adapter} diagnosticsController={diagnostics} autoStart={false} manageLifecycle={false} /><View pointerEvents="none" style={styles.status}><Text testID="native-smoke-status" accessibilityLabel={JSON.stringify(display)} numberOfLines={1} style={styles.text}>{JSON.stringify(display)}</Text></View></View>;
}
const styles = StyleSheet.create({ full: { flex: 1 }, status: { position: 'absolute', bottom: 0, left: 0, right: 0, padding: 7, backgroundColor: '#142C3B' }, text: { fontSize: 10, color: '#FFF' } });
