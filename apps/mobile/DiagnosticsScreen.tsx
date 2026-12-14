import { useSyncExternalStore } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { Locale, ObdCapture, ObdEcuSummary, ObdProtocol } from '@dakzo/core';
import { decodeObdQuery, getObdFaultDefinition, getObdPidDefinition, OBD_PID_CATALOG, OBD_PROTOCOLS, summarizeObdCapture } from '@dakzo/core';
import type { DiagnosticsControllerView } from './src/diagnostics/contracts.ts';
import { diagnosticIssueKey, diagnosticOutcomeKey, diagnosticProtocolText, diagnosticText, diagnosticUploadKey, type DiagnosticTextKey } from './src/diagnostics/diagnostics-i18n.ts';
import { diagnosticDate, diagnosticDisplayText, diagnosticFaultGroups, diagnosticNumber, diagnosticsUi, diagnosticVehicleLabel } from './src/diagnostics/diagnostics-ui.ts';
import { Button, Choice, s } from './src/native-components.tsx';

type Props = { controller: DiagnosticsControllerView; locale: Locale; onOpenAdapter: () => void };

export default function DiagnosticsScreen({ controller, locale, onOpenAdapter }: Props) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const ui = diagnosticsUi(state);
  const t = (key: DiagnosticTextKey, values?: Record<string, string | number>) => diagnosticText(locale, key, values);
  const rtl = locale === 'ar'; const textStyle = rtl ? s.rtlText : undefined;
  const run = (action: () => Promise<unknown>) => { void action().catch(() => { /* The controller exposes bounded issue codes. */ }); };
  const capture = state.activeCapture ?? ui.record?.capture ?? null;

  return <View style={s.stack} testID="diagnostics-screen">
    <Text accessibilityRole="header" style={[s.heading, textStyle]}>{t('title')}</Text>
    <Text style={[s.help, textStyle]}>{t('subtitle')}</Text>
    {!state.readAccess ? <View style={s.notice} testID="diagnostics-access"><Text style={[s.body, textStyle]}>{t('accessRequired')}</Text></View> : <>
      {state.offline && <View style={s.notice} testID="diagnostics-offline"><Text style={[s.help, textStyle]}>{t('offline')}</Text></View>}
      {state.issue && <View accessibilityLiveRegion="polite" style={s.errorNotice} testID="diagnostics-issue"><Text style={[s.body, textStyle]}>{t(diagnosticIssueKey(state.issue))}</Text></View>}
      <View style={s.card} testID="diagnostics-capture-card">
        <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('scope')}</Text>
        <Text style={[s.help, textStyle]}>{t('scopeHelp')}</Text>
        <Choice id="diagnostics-vehicle" label={t('vehicle')} value={state.vehicleId ?? ''} choices={[{ value: '', label: t('allVehicles') }, ...state.vehicles.map(vehicle => ({ value: vehicle.id, label: diagnosticVehicleLabel(vehicle) }))]} none={t('chooseVehicle')} onChange={id => controller.selectVehicle(id || null)} disabled={!ui.canSelect} rtl={rtl}/>
        {!state.vehicles.length && <Text style={[s.help, textStyle]}>{t('noVehicles')}</Text>}
        {state.runAccess ? <>
          <Choice id="diagnostics-job" label={t('job')} value={state.jobId ?? ''} choices={[{ value: '', label: t('noJob') }, ...ui.jobs.map(job => ({ value: job.id, label: diagnosticDisplayText(job.reference) }))]} none={t('noJob')} onChange={id => controller.selectJob(id || null)} disabled={!ui.canSelect || !ui.vehicle} rtl={rtl}/>
          <Choice id="diagnostics-protocol" label={t('protocol')} value={state.protocol} choices={OBD_PROTOCOLS.map(protocol => ({ value: protocol, label: diagnosticProtocolText(locale, protocol) }))} none={t('protocol')} onChange={protocol => controller.selectProtocol(protocol as ObdProtocol)} disabled={!ui.canSelect} rtl={rtl}/>
          <Text style={[s.help, textStyle]}>{t('protocolHelp')}</Text>
          {!state.adapterReady && !ui.canCancel && <><Text style={[s.help, textStyle]}>{t('adapterRequired')}</Text><Button id="diagnostics-open-adapter" secondary disabled={ui.busy} onPress={onOpenAdapter}>{t('openAdapter')}</Button></>}
          <Text style={[s.help, textStyle]}>{t('captureHelp')}</Text>
          {ui.canCancel ? <View style={s.stack} testID="diagnostics-progress" accessibilityLiveRegion="polite">
            <View style={[s.titleRow, rtl && s.rtlRow]}><ActivityIndicator color="#0B7768"/><Text style={[s.body, textStyle]}>{t('capturing')}</Text></View>
            <Text style={[s.help, textStyle]}>{t('progress', { count: diagnosticNumber(state.activeCapture?.queries.length ?? 0, locale) })}</Text>
            {state.currentRequest && <Text style={[s.help, textStyle]}>{t('currentRequest')}: <Text style={d.identifier}>{state.currentRequest}</Text></Text>}
            <Button id="diagnostics-cancel" secondary onPress={() => run(() => controller.cancel())}>{t('cancel')}</Button>
          </View> : <Button id="diagnostics-capture" disabled={!ui.canCapture} onPress={() => run(() => controller.capture())}>{t('capture')}</Button>}
        </> : <Text style={[s.help, textStyle]}>{t('readOnly')}</Text>}
      </View>

      {capture && <View style={s.stack} testID="diagnostics-result"><DiagnosticResult capture={capture} locale={locale}/>
        {ui.record && capture.id === ui.record.capture.id && <View style={s.card} testID="diagnostics-upload-card">
          <Text style={[s.localTag, textStyle]}>{t(diagnosticUploadKey(ui.record.uploadState))}</Text>
          {ui.record.uploadState === 'uncertain' && <Text style={[s.help, textStyle]}>{t('uncertainHelp')}</Text>}
          {ui.record.errorCode && <Text style={[s.help, textStyle]}>{t(diagnosticIssueKey(ui.record.errorCode))}</Text>}
          {ui.record.serverSession && <><Text style={[s.help, textStyle]}>{t('capturedBy')}: {diagnosticDisplayText(ui.record.serverSession.capturedByName)}</Text><Text style={[s.help, textStyle]}>{t('receivedAt')}: {diagnosticDate(ui.record.serverSession.receivedAt, locale)}</Text></>}
          {state.runAccess && ui.record.capture.outcome !== 'running' && ui.record.capture.source === 'vehicle' && ui.record.uploadState !== 'sent' && <><Text style={[s.help, textStyle]}>{t('uploadHelp')}</Text><Button id="diagnostics-upload" disabled={!ui.canUpload} onPress={() => run(() => controller.upload(ui.record!.capture.id))}>{t(ui.record.uploadState === 'uncertain' ? 'retryUpload' : 'upload')}</Button></>}
        </View>}
      </View>}

      <View style={s.card} testID="diagnostics-history">
        <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('history')}</Text>
        <Text style={[s.help, textStyle]}>{t('cacheLimit')}</Text>
        <Button id="diagnostics-refresh" secondary disabled={!ui.canRefresh} onPress={() => run(() => controller.refreshShared())}>{t('refresh')}</Button>
        <Button id="diagnostics-reload" secondary disabled={!ui.canReload} onPress={() => run(() => controller.reload())}>{t('reload')}</Button>
        {state.phase === 'loading' && <Text accessibilityLiveRegion="polite" style={[s.help, textStyle]}>{t('loading')}</Text>}
        {!ui.records.length && state.phase !== 'loading' && <Text style={[s.help, textStyle]}>{t('emptyHistory')}</Text>}
        {ui.records.map((record, index) => <View key={record.capture.id} style={[d.historyRow, record.capture.id === state.selectedRecordId && d.selected]} testID={'diagnostics-history-item-' + index}>
          <Text style={[s.body, textStyle]}>{diagnosticVehicleLabel(record.capture.vehicle)}</Text>
          <Text style={[s.help, textStyle]}>{diagnosticDate(record.capture.startedAt, locale)} · {t(diagnosticOutcomeKey(record.capture.outcome))}</Text>
          {record.capture.source === 'fixture' && <Text style={[s.localTag, textStyle]}>{t('fixture')}</Text>}
          <Text style={[s.help, textStyle]}>{t(diagnosticUploadKey(record.uploadState))}</Text>
          <Button id={'diagnostics-view-' + index} secondary disabled={!ui.canSelect} onPress={() => controller.selectRecord(record.capture.id)}>{t(record.capture.id === state.selectedRecordId ? 'selected' : 'view')}</Button>
        </View>)}
      </View>
    </>}
    <DiagnosticCoverage locale={locale}/>
  </View>;
}

function DiagnosticResult({ capture, locale }: { capture: ObdCapture; locale: Locale }) {
  const summary = summarizeObdCapture(capture);
  const t = (key: DiagnosticTextKey, values?: Record<string, string | number>) => diagnosticText(locale, key, values);
  const textStyle = locale === 'ar' ? s.rtlText : undefined;
  const vinKeys: Record<typeof summary.vinAssociation.status, DiagnosticTextKey> = { matches: 'vinMatches', mismatch: 'vinMismatch', conflicting: 'vinConflicting', not_recorded: 'vinNotRecorded', not_reported: 'vinNotReported' };
  const identityWarning = ['mismatch', 'conflicting'].includes(summary.vinAssociation.status);
  return <>
    <View style={s.card} testID="diagnostics-result-summary">
      <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('result')}</Text>
      {capture.source === 'fixture' && <View style={s.errorNotice} testID="diagnostics-fixture"><Text style={[s.label, textStyle]}>{t('fixture')}</Text><Text style={[s.help, textStyle]}>{t('fixtureHelp')}</Text></View>}
      <Text accessibilityLiveRegion="polite" style={[s.status, textStyle]}>{t(diagnosticOutcomeKey(capture.outcome))}</Text>
      {capture.issue && <Text style={[s.help, textStyle]}>{t(diagnosticIssueKey(capture.issue))}</Text>}
      <Text style={[s.body, textStyle]}>{diagnosticVehicleLabel(capture.vehicle)}</Text>
      <Text style={[s.help, textStyle]}>{t('startedAt')}: {diagnosticDate(capture.startedAt, locale)}</Text>
      <Text style={[s.help, textStyle]}>{t('endedAt')}: {diagnosticDate(capture.endedAt, locale)}</Text>
      <Text style={[s.help, textStyle]}>{t('protocol')}: {diagnosticProtocolText(locale, capture.protocol)}</Text>
      <Text style={[s.help, textStyle]}>{t('adapter')}: <Text style={d.identifier}>{capture.adapter.model}</Text></Text>
      <Text style={[s.help, textStyle]}>{t('firmware')}: <Text style={d.identifier}>{diagnosticDisplayText(capture.adapter.firmware)}</Text></Text>
      <Text style={[s.help, textStyle]}>{t('observationHelp')}</Text>
    </View>
    <View style={identityWarning ? [s.card, d.warning] : s.card} testID="diagnostics-vin">
      <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('vin')}</Text>
      <Text style={[s.body, textStyle]}>{t(vinKeys[summary.vinAssociation.status])}</Text>
      <Text style={[s.help, textStyle]}>{t('selectedVin')}</Text><Text selectable style={[s.mono, d.identifier]}>{summary.vinAssociation.selectedVin ?? t('notRecorded')}</Text>
      {summary.vinAssociation.reportedVins.map(item => <View key={item.ecuId} style={s.field}><Text style={[s.help, textStyle]}>{t('reportedVin')} · <Text style={d.identifier}>{item.ecuId}</Text></Text><Text selectable style={[s.mono, d.identifier]}>{item.vin}</Text></View>)}
    </View>
    {!summary.ecus.length && <View style={s.notice}><Text style={[s.body, textStyle]}>{t('noEcus')}</Text></View>}
    {summary.ecus.map(ecu => <DiagnosticEcu key={ecu.ecuId} ecu={ecu} capture={capture} locale={locale}/>)}
    <View style={s.card} testID="diagnostics-queries">
      <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('queryEvidence')}</Text>
      <Text style={[s.help, textStyle]}>{t('queryCaution')}</Text>
      {!summary.queries.length && <Text style={[s.help, textStyle]}>{t('noQueries')}</Text>}
      {summary.queries.map((query, index) => <View key={index} style={d.evidenceRow}><Text style={[s.mono, d.identifier]}>{query.request}</Text><Text style={[s.help, textStyle]}>{query.pending ? t('responsePending') : query.status === 'received' ? t('queryReceived', { ok: diagnosticNumber(query.successfulEcus, locale), total: diagnosticNumber(query.ecuCount, locale) }) : t(query.status === 'no_data' ? 'noData' : query.status === 'adapter_error' ? 'adapterError' : 'invalidResponse')}</Text><Text style={[s.help, textStyle]}>{diagnosticDate(query.capturedAt, locale)}</Text></View>)}
    </View>
  </>;
}

function DiagnosticEcu({ ecu, capture, locale }: { ecu: ObdEcuSummary; capture: ObdCapture; locale: Locale }) {
  const t = (key: DiagnosticTextKey, values?: Record<string, string | number>) => diagnosticText(locale, key, values);
  const textStyle = locale === 'ar' ? s.rtlText : undefined;
  const faultGroups = diagnosticFaultGroups(capture, ecu.ecuId, decodeObdQuery);
  const reading = (item: ObdEcuSummary['readings'][number] | ObdEcuSummary['freezeFrame']['readings'][number]) => <View key={item.pid} style={d.evidenceRow}><Text style={[s.body, textStyle]}>{getObdPidDefinition(item.pid).label[locale]}</Text><Text style={[s.mono, d.identifier]}>{diagnosticNumber(item.value, locale)} {item.unit}</Text><Text style={[s.help, textStyle]}>{diagnosticDate(item.capturedAt, locale)}</Text></View>;
  return <View style={s.card} testID={'diagnostics-ecu-' + ecu.ecuId}>
    <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('ecu')} <Text style={d.identifier}>{ecu.ecuId}</Text></Text>
    {ecu.monitorStatus && <View style={s.notice}><Text style={[s.body, textStyle]}>{t(ecu.monitorStatus.mil ? 'milOn' : 'milOff')}</Text><Text style={[s.help, textStyle]}>{t('monitorCount', { count: diagnosticNumber(ecu.monitorStatus.dtcCount, locale) })}</Text></View>}
    {faultGroups.map(group => <View key={group.status} style={d.section} testID={'diagnostics-' + ecu.ecuId + '-' + group.status}>
      <Text accessibilityRole="header" style={[s.subheading, textStyle]}>{t(group.status)}</Text>
      {group.state !== 'reported' ? <Text style={[s.help, textStyle]}>{t(group.state)}</Text> : group.codes.length === 0 ? <Text style={[s.help, textStyle]}>{t('noCodes')}</Text> : group.codes.map(code => {
        const definition = getObdFaultDefinition(code, locale);
        return <View key={code} style={d.fault}><Text selectable style={[s.mono, d.identifier]}>{code}</Text><Text style={[s.body, textStyle]}>{definition?.title ?? t('unknownCode')}</Text>{definition && <Text style={[s.help, textStyle]}>{definition.guidance}</Text>}</View>;
      })}
    </View>)}
    <View style={d.section}><Text accessibilityRole="header" style={[s.subheading, textStyle]}>{t('readings')}</Text>{ecu.readings.length ? ecu.readings.map(reading) : <Text style={[s.help, textStyle]}>{t('noReadings')}</Text>}</View>
    <View style={d.section} testID={'diagnostics-freeze-' + ecu.ecuId}>
      <Text accessibilityRole="header" style={[s.subheading, textStyle]}>{t('freeze')}</Text>
      {ecu.freezeFrame.status === 'available' ? <><Text style={[s.help, textStyle]}>{t('freezeTrigger')}: <Text style={d.identifier}>{ecu.freezeFrame.triggerCode}</Text></Text>{ecu.freezeFrame.readings.length ? ecu.freezeFrame.readings.map(reading) : <Text style={[s.help, textStyle]}>{t('noFreezeReadings')}</Text>}</> : <Text style={[s.help, textStyle]}>{t(ecu.freezeFrame.status === 'none' ? 'freezeNone' : ecu.freezeFrame.status === 'not_requested' ? 'freezeNotRequested' : 'freezeUnavailable')}</Text>}
    </View>
    {ecu.issues.map((issue, index) => <View key={index} style={s.notice}><Text style={[s.mono, d.identifier]}>{issue.request}</Text><Text style={[s.help, textStyle]}>{t(issue.pending ? 'responsePending' : issue.status === 'negative_response' ? 'negativeResponse' : issue.status === 'no_response' ? 'noEcuResponse' : 'invalidResponse')}</Text>{issue.negativeCode !== null && <Text style={[s.help, textStyle]}>{t('negativeCode')}: <Text style={d.identifier}>{'0x' + issue.negativeCode.toString(16).toUpperCase().padStart(2, '0')}</Text></Text>}</View>)}
    <View style={d.section} testID={'diagnostics-observed-' + ecu.ecuId}>
      <Text accessibilityRole="header" style={[s.subheading, textStyle]}>{t('observed')}</Text>
      <Text style={[s.help, textStyle]}>{t('observedHelp')}</Text>
      {!ecu.support.length && <Text style={[s.help, textStyle]}>{t('noObserved')}</Text>}
      {ecu.support.map((support, index) => <View key={index} style={d.evidenceRow}><Text style={[s.help, textStyle]}>{t('service')} <Text style={d.identifier}>{support.service}</Text> · {t('page')} <Text style={d.identifier}>{support.page.toString(16).toUpperCase().padStart(2, '0')}</Text></Text><Text selectable style={[s.mono, d.identifier]}>{support.pids.length ? support.pids.map(pid => pid.toString(16).toUpperCase().padStart(2, '0')).join(' · ') : t('noPids')}</Text></View>)}
    </View>
  </View>;
}

function DiagnosticCoverage({ locale }: { locale: Locale }) {
  const t = (key: DiagnosticTextKey) => diagnosticText(locale, key); const textStyle = locale === 'ar' ? s.rtlText : undefined;
  return <View style={s.card} testID="diagnostics-coverage">
    <Text accessibilityRole="header" style={[s.cardTitle, textStyle]}>{t('coverage')}</Text>
    <Text style={[s.subheading, textStyle]}>{t('implemented')}</Text><Text style={[s.help, textStyle]}>{t('implementedHelp')}</Text>
    <Text style={[s.help, textStyle]}>{OBD_PID_CATALOG.map(pid => pid.label[locale]).join(' · ')}</Text>
    <Text style={[s.localTag, textStyle]}>{t('physicalPending')}</Text><Text style={[s.help, textStyle]}>{t('physicalHelp')}</Text>
  </View>;
}

const d = StyleSheet.create({
  identifier: { writingDirection: 'ltr', textAlign: 'left' },
  historyRow: { borderTopWidth: 1, borderTopColor: '#E3ECE8', paddingTop: 12, gap: 7 },
  selected: { borderColor: '#0B7768', borderStartWidth: 3, paddingStart: 10 },
  section: { gap: 8, borderTopWidth: 1, borderTopColor: '#E3ECE8', paddingTop: 14, marginTop: 4 },
  evidenceRow: { gap: 3, paddingVertical: 7 },
  fault: { backgroundColor: '#F8FAF9', borderRadius: 10, padding: 12, gap: 5 },
  warning: { backgroundColor: '#FFF6ED', borderColor: '#F1CFAF' },
});
