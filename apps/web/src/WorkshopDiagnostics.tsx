import { useEffect, useRef, useState } from 'react';
import type { DiagnosticSession, Locale, ObdCapture, ObdEcuSummary, WorkshopSnapshot } from '@dakzo/core';
import { decodeObdQuery, diagnosticDate, diagnosticDisplayText, diagnosticFaultGroups, diagnosticIssueKey, diagnosticNumber, diagnosticOutcomeKey, diagnosticProtocolText, diagnosticText, diagnosticVehicleLabel, getObdFaultDefinition, getObdPidDefinition, OBD_PID_CATALOG, summarizeObdCapture } from '@dakzo/core';
import type { DiagnosticTextKey } from '@dakzo/core';
import { AccountApiError } from './account-client';
import { DiagnosticsApi } from './diagnostics-client';
import { DiagnosticEvidence } from './DiagnosticEvidence';
import { DiagnosticComparison } from './DiagnosticComparison';
import { diagnosticReport, reportLabels } from './diagnostic-report';
import { vehicleServiceTimeline } from './vehicle-service-timeline';
import { workshopText } from './workshop-i18n';
import './diagnostics.css';

type PageState = { scope: string; phase: 'loading' | 'ready' | 'error'; sessions: DiagnosticSession[]; cursor: string | null; error: DiagnosticTextKey | null };
type DetailState = { selection: string; phase: 'loading' | 'ready' | 'error'; session: DiagnosticSession | null; error: DiagnosticTextKey | null };
const denied = (error: unknown) => error instanceof AccountApiError && [401, 403].includes(error.status);
const errorKey = (error: unknown) => diagnosticIssueKey(error instanceof AccountApiError ? error.code : 'network_error');

/** The parent keys this component by authenticated user, garage and permissions. */
export default function WorkshopDiagnostics({ api, data, locale }: { api: DiagnosticsApi; data: WorkshopSnapshot; locale: Locale }) {
  const t = (key: DiagnosticTextKey, values?: Record<string, string | number>) => diagnosticText(locale, key, values);
  const readAccess = data.permissions.includes('diagnostics:read');
  const [vehicleId, setVehicleId] = useState('');
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<PageState>({ scope: '', phase: 'loading', sessions: [], cursor: null, error: null });
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<DetailState>({ selection: '', phase: 'loading', session: null, error: null });
  const [moreBusy, setMoreBusy] = useState(false);
  const generation = useRef(0); const pagination = useRef<AbortController | null>(null);
  const scope = data.garageId + ':' + vehicleId + ':' + String(readAccess);
  const currentScope = useRef(scope); currentScope.current = scope;
  const visible = page.scope === scope ? page : null;
  const selection = scope + ':' + selectedId;
  const chosen = detail.selection === selection ? detail : null;

  useEffect(() => {
    const controller = new AbortController(); const token = ++generation.current;
    pagination.current?.abort(); pagination.current = null; setMoreBusy(false);
    setSelectedId(''); setDetail({ selection: '', phase: 'loading', session: null, error: null });
    setPage({ scope, phase: 'loading', sessions: [], cursor: null, error: null });
    if (readAccess) void api.list(data.garageId, vehicleId ? { vehicleId } : {}, controller.signal).then(next => {
      if (controller.signal.aborted || token !== generation.current || currentScope.current !== scope) return;
      setPage({ scope, phase: 'ready', sessions: next.sessions, cursor: next.nextCursor, error: null });
    }).catch(error => {
      if (!controller.signal.aborted && token === generation.current && currentScope.current === scope) setPage({ scope, phase: 'error', sessions: [], cursor: null, error: errorKey(error) });
    });
    return () => { controller.abort(); pagination.current?.abort(); pagination.current = null; generation.current++; };
  }, [api, data.garageId, vehicleId, readAccess, revision, scope]);

  useEffect(() => {
    if (!readAccess || !selectedId || !visible?.sessions.some(session => session.id === selectedId)) return;
    const controller = new AbortController();
    setDetail({ selection, phase: 'loading', session: null, error: null });
    void api.read(data.garageId, selectedId, controller.signal).then(session => {
      if (!controller.signal.aborted && currentScope.current === scope) {
        if (vehicleId && session.vehicleId !== vehicleId) throw new AccountApiError('invalid_response');
        setDetail({ selection, phase: 'ready', session, error: null });
      }
    }).catch(error => {
      if (controller.signal.aborted || currentScope.current !== scope) return;
      setDetail({ selection, phase: 'error', session: null, error: errorKey(error) });
      if (denied(error)) { setPage({ scope, phase: 'error', sessions: [], cursor: null, error: errorKey(error) }); setSelectedId(''); }
    });
    return () => controller.abort();
  }, [api, data.garageId, selectedId, readAccess, selection, scope, vehicleId, visible?.sessions]);

  const more = async () => {
    if (!visible?.cursor || visible.phase !== 'ready' || pagination.current || !readAccess) return;
    const controller = new AbortController(); const token = generation.current; pagination.current = controller; setMoreBusy(true);
    try {
      const next = await api.list(data.garageId, { ...(vehicleId ? { vehicleId } : {}), cursor: visible.cursor }, controller.signal);
      if (controller.signal.aborted || token !== generation.current || currentScope.current !== scope) return;
      setPage(current => current.scope === scope ? { ...current, error: null, sessions: [...current.sessions, ...next.sessions.filter(session => !current.sessions.some(existing => existing.id === session.id))], cursor: next.nextCursor } : current);
    } catch (error) {
      if (!controller.signal.aborted && token === generation.current && currentScope.current === scope) {
        setPage(current => ({ ...current, ...(denied(error) ? { phase: 'error', sessions: [], cursor: null } : {}), error: errorKey(error) }));
        if (denied(error)) setSelectedId('');
      }
    } finally { if (pagination.current === controller) { pagination.current = null; setMoreBusy(false); } }
  };
  const timeline = vehicleServiceTimeline(data, vehicleId, visible?.sessions ?? []);
  const refresh = () => { pagination.current?.abort(); generation.current++; setRevision(value => value + 1); };

  return <div className="diagnostics-page" data-testid="diagnostics-screen" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
    <section className="panel diagnostics-intro"><span className="eyebrow">{t('scope')}</span><h2>{t('history')}</h2><p>{t('browserHelp')}</p><p>{t('scopeHelp')}</p></section>
    {!readAccess ? <div className="workshop-notice" role="status">{t('accessRequired')}</div> : <>
      <div className="diagnostics-toolbar"><label><span>{t('vehicle')}</span><select value={vehicleId} onChange={event => setVehicleId(event.currentTarget.value)} data-testid="diagnostics-vehicle"><option value="">{t('allVehicles')}</option>{data.vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{diagnosticVehicleLabel(vehicle)}</option>)}</select></label><button type="button" className="button secondary" onClick={refresh} disabled={!visible || visible.phase === 'loading' || moreBusy} data-testid="diagnostics-refresh">{t('refresh')}</button></div>
      {!!timeline.length && <details className="panel diagnostics-intro" data-testid="vehicle-service-timeline">
        <summary>{{ en: 'Vehicle service timeline', fr: 'Historique des interventions', ar: 'سجل خدمات المركبة' }[locale]}</summary>
        <ol>{timeline.map(row => <li key={row.kind + row.id}>
          <time dateTime={row.timestamp}>{diagnosticDate(row.timestamp, locale)}</time>{' · '}
          {row.kind === 'scan' ? <button type="button" className="text-button" onClick={() => setSelectedId(row.id)}>
            {t(diagnosticOutcomeKey(row.record.capture.outcome))}{row.record.capture.source === 'fixture' ? ' · ' + t('fixture') : ''}
          </button> : row.kind === 'job' ? <><bdi>{row.record.reference}</bdi>{' · '}{workshopText(locale, row.record.status)}</>
            : <><bdi>{row.record.service}</bdi>{' · '}{workshopText(locale, row.record.status)}</>}
        </li>)}</ol>
      </details>}
      {visible?.error && <div className="workshop-notice is-error" role="alert">{t(visible.error)}</div>}
      <div className="diagnostics-workspace">
        <section className="panel diagnostics-list" data-testid="diagnostics-history" aria-label={t('history')} aria-busy={!visible || visible.phase === 'loading' || moreBusy}>
          {!visible || visible.phase === 'loading' ? <p className="diagnostics-empty" role="status">{t('loading')}</p> : !visible.sessions.length && visible.phase !== 'error' ? <p className="diagnostics-empty">{t('emptyHistory')}</p> : null}
          <ul>{visible?.sessions.map(session => <li key={session.id}><button type="button" className={'diagnostics-record' + (selectedId === session.id ? ' is-selected' : '')} onClick={() => setSelectedId(session.id)} aria-pressed={selectedId === session.id}>
            <strong dir="auto">{diagnosticVehicleLabel(session.capture.vehicle)}</strong><time dateTime={session.capture.startedAt}>{diagnosticDate(session.capture.startedAt, locale)}</time><span>{t(diagnosticOutcomeKey(session.capture.outcome))}</span>{session.capture.source === 'fixture' && <span className="diagnostics-fixture-label">{t('fixture')}</span>}<small>{t('sent')}</small><span className="diagnostics-view-label">{t(selectedId === session.id ? 'selected' : 'view')}</span>
          </button></li>)}</ul>
          {visible?.cursor && <button type="button" className="button secondary" disabled={moreBusy} onClick={() => void more()}>{t(moreBusy ? 'loading' : 'more')}</button>}
        </section>
        <div className="diagnostics-details" data-testid="diagnostics-result" aria-live="polite">
          {selectedId && (!chosen || chosen.phase === 'loading') && <section className="panel diagnostics-intro"><p role="status">{t('loading')}</p></section>}
          {chosen?.error && <div className="workshop-notice is-error" role="alert">{t(chosen.error)}</div>}
          {chosen?.session && <><DiagnosticComparison key={selection} session={chosen.session} sessions={visible?.sessions ?? []} locale={locale} api={api}/><SavedDiagnostic key={selection} session={chosen.session} locale={locale} data={data} api={api}/><DiagnosticEvidence key={selection} api={api} data={data} session={chosen.session} locale={locale}/></>}
          {!selectedId && visible?.sessions.length ? <section className="panel diagnostics-intro"><h2>{t('result')}</h2><p>{t('view')}</p><p>{t('observationHelp')}</p></section> : null}
        </div>
      </div>
    </>}
    <section className="panel diagnostics-coverage" data-testid="diagnostics-coverage"><h2>{t('coverage')}</h2><h3>{t('implemented')}</h3><p>{t('implementedHelp')}</p><p>{OBD_PID_CATALOG.map(pid => pid.label[locale]).join(' · ')}</p><div className="workshop-notice is-warning"><div><strong>{t('physicalPending')}</strong><p>{t('physicalHelp')}</p></div></div></section>
  </div>;
}

function SavedDiagnostic({ session, locale, data, api }: { session: DiagnosticSession; locale: Locale; data: WorkshopSnapshot; api: DiagnosticsApi }) {
  const pending = useRef<AbortController | null>(null);
  const [reportState, setReportState] = useState<'ready' | 'saving' | 'error'>('ready');
  useEffect(() => () => pending.current?.abort(), []);
  const saveReport = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setReportState('saving');
    try {
      // Recheck server permissions instead of exporting from a possibly stale cached result.
      const fresh = await api.read(data.garageId, session.id, controller.signal);
      if (controller.signal.aborted) return;
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([diagnosticReport(fresh, locale)], { type: 'text/plain;charset=utf-8' }));
      try {
        link.href = url;
        link.download = 'dakzo-diagnostic-report.txt';
        link.click();
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setReportState('ready');
    } catch { if (!controller.signal.aborted) setReportState('error'); }
    finally { pending.current = null; }
  };
  const capture = session.capture; const summary = summarizeObdCapture(capture);
  const t = (key: DiagnosticTextKey, values?: Record<string, string | number>) => diagnosticText(locale, key, values);
  const vinKeys: Record<typeof summary.vinAssociation.status, DiagnosticTextKey> = { matches: 'vinMatches', mismatch: 'vinMismatch', conflicting: 'vinConflicting', not_recorded: 'vinNotRecorded', not_reported: 'vinNotReported' };
  const job = capture.jobId ? data.jobs.find(item => item.id === capture.jobId) : null;
  return <>
    <section className="panel diagnostics-summary" data-testid="diagnostics-result-summary"><div className="diagnostics-result-heading"><h2>{t('result')}</h2><span className="badge neutral">{t(diagnosticOutcomeKey(capture.outcome))}</span></div>
      {capture.source === 'fixture' && <div className="workshop-notice is-warning" data-testid="diagnostics-fixture"><div><strong>{t('fixture')}</strong><p>{t('fixtureHelp')}</p></div></div>}
      {capture.issue && <div className="workshop-notice is-warning"><p>{t(diagnosticIssueKey(capture.issue))}</p></div>}
      <h3 dir="auto">{diagnosticVehicleLabel(capture.vehicle)}</h3><dl className="diagnostics-metadata"><div><dt>{t('startedAt')}</dt><dd>{diagnosticDate(capture.startedAt, locale)}</dd></div><div><dt>{t('endedAt')}</dt><dd>{diagnosticDate(capture.endedAt, locale)}</dd></div><div><dt>{t('capturedBy')}</dt><dd dir="auto">{diagnosticDisplayText(session.capturedByName)}</dd></div><div><dt>{t('receivedAt')}</dt><dd>{diagnosticDate(session.receivedAt, locale)}</dd></div><div><dt>{t('protocol')}</dt><dd>{diagnosticProtocolText(locale, capture.protocol)}</dd></div><div><dt>{t('adapter')}</dt><dd><bdi>{capture.adapter.model}</bdi></dd></div><div><dt>{t('firmware')}</dt><dd><bdi>{diagnosticDisplayText(capture.adapter.firmware)}</bdi></dd></div><div><dt>{t('job')}</dt><dd dir="auto">{job ? diagnosticDisplayText(job.reference) : capture.jobId ?? t('noJob')}</dd></div></dl><p>{t('observationHelp')}</p>
      <button type="button" className="button secondary" onClick={() => void saveReport()} disabled={reportState === 'saving'} data-testid="diagnostics-download">{reportLabels[locale].save}</button>
      {reportState === 'error' && <p role="alert">{reportLabels[locale].error}</p>}
    </section>
    <section className="panel diagnostics-vin" data-testid="diagnostics-vin"><h3>{t('vin')}</h3><div className={'workshop-notice ' + (['mismatch', 'conflicting'].includes(summary.vinAssociation.status) ? 'is-warning' : '')}><p>{t(vinKeys[summary.vinAssociation.status])}</p></div><dl className="diagnostics-metadata"><div><dt>{t('selectedVin')}</dt><dd><bdi>{summary.vinAssociation.selectedVin ?? t('notRecorded')}</bdi></dd></div>{summary.vinAssociation.reportedVins.map(item => <div key={item.ecuId}><dt>{t('reportedVin')} · <bdi>{item.ecuId}</bdi></dt><dd><bdi>{item.vin}</bdi></dd></div>)}</dl></section>
    {!summary.ecus.length && <div className="workshop-notice is-warning"><p>{t('noEcus')}</p></div>}
    {summary.ecus.map(ecu => <EcuResult key={ecu.ecuId} ecu={ecu} capture={capture} locale={locale}/>)}
    <section className="panel diagnostics-query" data-testid="diagnostics-queries"><h3>{t('queryEvidence')}</h3><p>{t('queryCaution')}</p>{!summary.queries.length && <p>{t('noQueries')}</p>}<ul className="diagnostics-query-list">{summary.queries.map((query, index) => <li key={index}><code>{query.request}</code><span>{query.pending ? t('responsePending') : query.status === 'received' ? t('queryReceived', { ok: diagnosticNumber(query.successfulEcus, locale), total: diagnosticNumber(query.ecuCount, locale) }) : t(query.status === 'no_data' ? 'noData' : query.status === 'adapter_error' ? 'adapterError' : 'invalidResponse')}</span><time dateTime={query.capturedAt}>{diagnosticDate(query.capturedAt, locale)}</time></li>)}</ul></section>
  </>;
}

function EcuResult({ ecu, capture, locale }: { ecu: ObdEcuSummary; capture: ObdCapture; locale: Locale }) {
  const t = (key: DiagnosticTextKey, values?: Record<string, string | number>) => diagnosticText(locale, key, values);
  const readingRows = (readings: ObdEcuSummary['readings']) => <dl className="diagnostics-readings">{readings.map(reading => <div key={reading.pid}><dt>{getObdPidDefinition(reading.pid).label[locale]} <code>{reading.pid}</code></dt><dd><bdi>{diagnosticNumber(reading.value, locale)} {reading.unit}</bdi><time dateTime={reading.capturedAt}>{diagnosticDate(reading.capturedAt, locale)}</time></dd></div>)}</dl>;
  return <section className="panel diagnostics-ecu" data-testid={'diagnostics-ecu-' + ecu.ecuId}>
    <h3>{t('ecu')} <code>{ecu.ecuId}</code></h3>
    {ecu.monitorStatus && <div className="diagnostics-monitor"><strong>{t(ecu.monitorStatus.mil ? 'milOn' : 'milOff')}</strong><p>{t('monitorCount', { count: diagnosticNumber(ecu.monitorStatus.dtcCount, locale) })}</p></div>}
    <div className="diagnostics-fault-groups">{diagnosticFaultGroups(capture, ecu.ecuId, decodeObdQuery).map(group => <section key={group.status}><h4>{t(group.status)}</h4>{group.state !== 'reported' ? <p>{t(group.state)}</p> : group.codes.length === 0 ? <p>{t('noCodes')}</p> : <ul>{group.codes.map(code => {
      const definition = getObdFaultDefinition(code, locale);
      return <li key={code}><code>{code}</code><strong>{definition?.title ?? t('unknownCode')}</strong>{definition && <p>{definition.guidance}</p>}</li>;
    })}</ul>}</section>)}</div>
    <section className="diagnostics-subsection"><h4>{t('readings')}</h4>{ecu.readings.length ? readingRows(ecu.readings) : <p>{t('noReadings')}</p>}</section>
    <section className="diagnostics-subsection" data-testid={'diagnostics-freeze-' + ecu.ecuId}><h4>{t('freeze')}</h4>{ecu.freezeFrame.status === 'available' ? <><p>{t('freezeTrigger')}: <code>{ecu.freezeFrame.triggerCode}</code></p>{ecu.freezeFrame.readings.length ? readingRows(ecu.freezeFrame.readings) : <p>{t('noFreezeReadings')}</p>}</> : <p>{t(ecu.freezeFrame.status === 'none' ? 'freezeNone' : ecu.freezeFrame.status === 'not_requested' ? 'freezeNotRequested' : 'freezeUnavailable')}</p>}</section>
    {ecu.issues.map((issue, index) => <div className="workshop-notice is-warning" key={index}><div><code>{issue.request}</code><p>{t(issue.pending ? 'responsePending' : issue.status === 'negative_response' ? 'negativeResponse' : issue.status === 'no_response' ? 'noEcuResponse' : 'invalidResponse')}{issue.negativeCode !== null && <> · {t('negativeCode')}: <code>{'0x' + issue.negativeCode.toString(16).toUpperCase().padStart(2, '0')}</code></>}</p></div></div>)}
    <details className="diagnostics-subsection" data-testid={'diagnostics-observed-' + ecu.ecuId}><summary>{t('observed')}</summary><p>{t('observedHelp')}</p>{!ecu.support.length && <p>{t('noObserved')}</p>}<ul className="diagnostics-support">{ecu.support.map((support, index) => <li key={index}><span>{t('service')} <code>{support.service}</code> · {t('page')} <code>{support.page.toString(16).toUpperCase().padStart(2, '0')}</code></span><p>{support.pids.length ? <code>{support.pids.map(pid => pid.toString(16).toUpperCase().padStart(2, '0')).join(' · ')}</code> : t('noPids')}</p></li>)}</ul></details>
  </section>;
}
