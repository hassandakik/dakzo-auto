import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale, WorkshopSnapshot } from '@dakzo/core';
import { localeDirection } from '@dakzo/core';
import AccountPage from './AccountPage';
import { AccountApi, AccountApiError } from './account-client';
import type { AccountSession } from './account-client';
import { Icon } from './DemoApp';
import { canResumeWorkshopOperation, hasUncertainOutcome, prepareWorkshopOperation, shouldRetainWorkshopOperation, snapshotMatchesScope, workshopScopeIdentity, WorkshopApi } from './workshop-client';
import type { PreparedWorkshopOperation } from './workshop-client';
import WorkshopContent from './WorkshopContent';
import GarageSetup from './GarageSetup';
import WorkshopDiagnostics from './WorkshopDiagnostics';
import { DiagnosticsApi } from './diagnostics-client';
import WorkshopDialogs from './WorkshopDialogs';
import { dateLabel, useWorkshopText } from './workshop-ui';
import type { EditorEntity, WorkshopCommand, WorkshopDialogState, WorkshopSection } from './workshop-ui';
import { workshopErrorKey } from './workshop-i18n';
import type { WorkshopTextKey } from './workshop-i18n';
import './workshop.css';

const isAborted = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

const sections: { section: WorkshopSection; icon: Parameters<typeof Icon>[0]['name']; finance?: boolean }[] = [
  { section: 'dashboard', icon: 'dashboard' }, { section: 'customers', icon: 'shield' },
  { section: 'vehicles', icon: 'car' }, { section: 'appointments', icon: 'calendar' },
  { section: 'jobs', icon: 'briefcase' }, { section: 'inventory', icon: 'box' },
  { section: 'estimates', icon: 'receipt', finance: true }, { section: 'invoices', icon: 'receipt', finance: true },
  { section: 'history', icon: 'clock' }, { section: 'diagnostics', icon: 'pulse' },
  { section: 'coding', icon: 'sliders' }, { section: 'account', icon: 'shield' },
];
const subtitles: Record<WorkshopSection, WorkshopTextKey> = {
  dashboard: 'overviewSubtitle', customers: 'customersSubtitle', vehicles: 'vehiclesSubtitle', appointments: 'appointmentsSubtitle',
  jobs: 'jobsSubtitle', inventory: 'inventorySubtitle', estimates: 'estimatesSubtitle', invoices: 'invoicesSubtitle',
  history: 'historySubtitle', account: 'accountSubtitle', diagnostics: 'diagnosticsSubtitle', coding: 'futureBody',
};
const createButtons: Partial<Record<WorkshopSection, { entity: EditorEntity; permission: string; label: WorkshopTextKey }>> = {
  customers: { entity: 'customers', permission: 'customers:write', label: 'newCustomer' },
  vehicles: { entity: 'vehicles', permission: 'vehicles:write', label: 'newVehicle' },
  appointments: { entity: 'appointments', permission: 'appointments:write', label: 'newAppointment' },
  jobs: { entity: 'jobs', permission: 'jobs:write', label: 'newJob' },
  inventory: { entity: 'parts', permission: 'inventory:write', label: 'newPart' },
  estimates: { entity: 'estimates', permission: 'invoices:write', label: 'newEstimate' },
  invoices: { entity: 'invoices', permission: 'invoices:write', label: 'newInvoice' },
};

export default function WorkshopApp({ onDemo }: { onDemo: () => void }) {
  const [accountApi] = useState(() => new AccountApi()); const [api] = useState(() => new WorkshopApi(accountApi));
  const [diagnosticsApi] = useState(() => new DiagnosticsApi(accountApi));
  const [locale, setLocale] = useState<Locale>(() => { try { const saved = localStorage.getItem('dakzo-auto-language'); return saved === 'ar' || saved === 'fr' ? saved : 'en'; } catch { return 'en'; } });
  const t = useWorkshopText(locale);
  const [session, setSession] = useState<AccountSession | null>(null); const [sessionReady, setSessionReady] = useState(false);
  const [selectedId, setSelectedId] = useState(''); const [section, setSection] = useState<WorkshopSection>('dashboard');
  const [snapshot, setSnapshot] = useState<WorkshopSnapshot | null>(null); const [snapshotScope, setSnapshotScope] = useState(''); const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [query, setQuery] = useState(''); const [includeArchived, setIncludeArchived] = useState(false);
  const [dialog, setDialog] = useState<WorkshopDialogState | null>(null); const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ key: WorkshopTextKey; error?: boolean } | null>(null);
  const [saving, setSaving] = useState(false); const [refreshing, setRefreshing] = useState(false); const [pending, setPending] = useState<PreparedWorkshopOperation | null>(null); const [pendingRecovery, setPendingRecovery] = useState(false);
  const action = useRef(false); const operation = useRef<PreparedWorkshopOperation | null>(null); const operationActor = useRef<string | null>(null); const loadGeneration = useRef(0); const mounted = useRef(true);
  const garage = session?.garages.find(item => item.id === selectedId) ?? session?.garages[0];
  const selectedGarage = useRef(garage?.id); selectedGarage.current = garage?.id;
  const requestScope = workshopScopeIdentity(session, garage?.id);
  const currentScope = useRef(''); currentScope.current = requestScope;
  const garageId = garage?.id; const userId = session?.user?.id;
  const validSnapshot = snapshotMatchesScope(snapshot, snapshotScope, requestScope, garageId) ? snapshot : null;
  const locked = saving || refreshing || pending !== null;
  const canReadFinance = validSnapshot?.finance !== null && validSnapshot?.finance !== undefined;
  const receiveSession = useCallback((next: AccountSession) => {
    const pendingGarage = operation.current && operationActor.current === next.user?.id ? next.garages.find(item => item.id === operation.current!.garageId) : undefined;
    const nextGarage = pendingGarage ?? next.garages.find(item => item.id === selectedGarage.current) ?? next.garages[0];
    const nextScope = workshopScopeIdentity(next, nextGarage?.id);
    if (currentScope.current !== nextScope) {
      currentScope.current = nextScope; loadGeneration.current++; setSnapshot(null); setSnapshotScope(''); setDialog(null); setDialogError(null);
    }
    setSession(next); setSessionReady(true);
    setSelectedId(current => pendingGarage?.id ?? (next.garages.some(item => item.id === current) ? current : next.garages[0]?.id ?? ''));
    if (!next.user) { loadGeneration.current++; setSnapshot(null); setDialog(null); setDialogError(null); }
  }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; loadGeneration.current++; }; }, []);
  useEffect(() => {
    document.documentElement.lang = locale; document.documentElement.dir = localeDirection(locale);
    try { localStorage.setItem('dakzo-auto-language', locale); } catch { /* Language preference is optional. */ }
  }, [locale]);
  useEffect(() => {
    const controller = new AbortController();
    void accountApi.session(controller.signal).then(next => { if (!controller.signal.aborted) receiveSession(next); }).catch(error => { if (!controller.signal.aborted && !isAborted(error)) setSessionReady(true); });
    return () => controller.abort();
  }, [accountApi, receiveSession]);

  const load = useCallback(async (id: string, scope: string, signal?: AbortSignal) => {
    const generation = ++loadGeneration.current;
    const next = await api.snapshot(id, signal);
    if (mounted.current && !signal?.aborted && generation === loadGeneration.current && currentScope.current === scope) {
      setSnapshot(next); setSnapshotScope(scope); setStatus('ready');
      if (next.finance === null) setSection(current => current === 'invoices' || current === 'estimates' ? 'dashboard' : current);
      return next;
    }
    return null;
  }, [api]);

  useEffect(() => {
    loadGeneration.current++; setSnapshot(null); setDialog(null); setDialogError(null); setQuery(''); setIncludeArchived(false); setNotice(null);
    if (!garageId || !userId) { setStatus('ready'); return; }
    const controller = new AbortController(); const scope = requestScope; setStatus('loading');
    void load(garageId, scope, controller.signal).catch(async error => {
      if (controller.signal.aborted || currentScope.current !== scope) return;
      setStatus('unavailable'); setSnapshot(null); setNotice({ key: workshopErrorKey(error instanceof AccountApiError ? error.code : 'network_error'), error: true });
      if (error instanceof AccountApiError && [401, 403, 404].includes(error.status)) {
        try { const next = await accountApi.session(controller.signal); if (!controller.signal.aborted) receiveSession(next); } catch { /* The unavailable state remains visible. */ }
      }
    });
    return () => { controller.abort(); loadGeneration.current++; };
  }, [garageId, userId, requestScope, load, accountApi, receiveSession]);

  const refresh = useCallback(async (silent = false) => {
    if (action.current || operation.current) return; action.current = true; setRefreshing(true);
    const requestedScope = currentScope.current;
    try {
      const next = await accountApi.session(); if (!mounted.current || currentScope.current !== requestedScope) return;
      const selected = next.garages.find(item => item.id === garageId) ?? next.garages[0];
      receiveSession(next);
      if (next.user && selected && selected.id === garageId) {
        await load(selected.id, workshopScopeIdentity(next, selected.id));
        if (!silent && mounted.current) setNotice({ key: 'refreshed' });
      } else { setSnapshot(null); setDialog(null); }
    } catch (error) {
      if (mounted.current && currentScope.current === requestedScope && !isAborted(error)) { setStatus('unavailable'); setSnapshot(null); setNotice({ key: workshopErrorKey(error instanceof AccountApiError ? error.code : 'network_error'), error: true }); }
    } finally { action.current = false; if (mounted.current) setRefreshing(false); }
  }, [accountApi, garageId, load, receiveSession]);
  useEffect(() => {
    const focus = () => { if (session?.user && document.visibilityState === 'visible') void refresh(true); };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [refresh, session?.user?.id]);

  const attempt = async (prepared: PreparedWorkshopOperation): Promise<boolean> => {
    if (action.current || !canResumeWorkshopOperation(prepared, operationActor.current, session)) return false;
    const alreadyUncertain = pending !== null; const recovering = pendingRecovery;
    action.current = true; operation.current = prepared; setSaving(true); setDialogError(null); setNotice(null);
    const scope = currentScope.current;
    try {
      const result = await api.mutate(prepared);
      if (!mounted.current || currentScope.current !== scope) return false;
      operation.current = null; operationActor.current = null; setPending(null); setPendingRecovery(false);
      try {
        const next = await load(prepared.garageId, scope);
        if (!next) return false;
        setDialogError(null); setNotice({ key: 'saved' });
        if (result.entity === 'invoices') { setSection('invoices'); setDialog({ kind: 'document', entity: 'invoices', id: result.id }); }
        else if (result.entity === 'estimates') { setSection('estimates'); setDialog({ kind: 'document', entity: 'estimates', id: result.id }); }
        else { setDialog(null); if (recovering) setSection(result.entity === 'payments' || result.entity === 'payment-reversals' ? 'invoices' : 'dashboard'); }
      } catch {
        setDialog(null); setSnapshot(null); setStatus('unavailable'); setNotice({ key: 'savedRefreshFailed', error: true });
      }
      return true;
    } catch (error) {
      if (!mounted.current || currentScope.current !== scope) return false;
      const code = error instanceof AccountApiError ? error.code : 'network_error'; setDialogError(code);
      if (shouldRetainWorkshopOperation(error, alreadyUncertain)) {
        setPending(prepared); setNotice({ key: 'errorRetry', error: true });
        if (!hasUncertainOutcome(error)) {
          setPendingRecovery(true); setDialog(null); setSnapshot(null); setSection('account');
          try { receiveSession(await accountApi.session()); } catch { /* The original save remains unresolved until account access returns. */ }
        }
      }
      else {
        operation.current = null; operationActor.current = null; setPending(null); setPendingRecovery(false); setNotice({ key: workshopErrorKey(code), error: true });
        if (error instanceof AccountApiError && [401, 403, 404].includes(error.status)) {
          setSnapshot(null); setDialog(null); setStatus('unavailable');
          try { receiveSession(await accountApi.session()); } catch { /* Retry remains explicit. */ }
        } else if (error instanceof AccountApiError && error.status === 409) {
          try { await load(prepared.garageId, scope); } catch { /* Preserve the entered form and show the conflict. */ }
        }
      }
      return false;
    } finally { action.current = false; if (mounted.current) setSaving(false); }
  };
  const command = async (request: WorkshopCommand): Promise<boolean> => {
    if (!garageId || !userId || locked || action.current || operation.current) return false;
    operationActor.current = userId;
    return attempt(prepareWorkshopOperation(garageId, request.path, request.method, request.body));
  };
  const retry = () => {
    if (!operation.current || action.current || !canResumeWorkshopOperation(operation.current, operationActor.current, session)) return;
    setSelectedId(operation.current.garageId); currentScope.current = workshopScopeIdentity(session, operation.current.garageId);
    void attempt(operation.current);
  };
  const navigate = (next: WorkshopSection) => { if (saving || operation.current && !(pendingRecovery && next === 'account')) return; setSection(next); setQuery(''); setIncludeArchived(false); setDialog(null); setDialogError(null); setNotice(null); };
  const open = (next: WorkshopDialogState) => { if (locked || action.current) return; setDialog(next); setDialogError(null); setNotice(null); };
  const showAccounts = section === 'account' || !session?.user || !garage;
  const title = showAccounts ? 'account' : section;
  const createAction = createButtons[section];
  const dialogVisible = dialog && validSnapshot && (!['document', 'payment'].includes(dialog.kind) || validSnapshot.finance !== null) && !(dialog.kind === 'editor' && ['estimates', 'invoices'].includes(dialog.entity) && validSnapshot.finance === null);
  const createAllowed = createAction && validSnapshot?.permissions.includes(createAction.permission);
  const prerequisiteMissing = createAction?.entity === 'vehicles' ? !validSnapshot?.customers.some(item => !item.archivedAt) : createAction?.entity === 'appointments' || createAction?.entity === 'jobs' ? !validSnapshot?.vehicles.some(item => !item.archivedAt) : createAction?.entity === 'estimates' || createAction?.entity === 'invoices' ? !validSnapshot?.jobs.some(item => item.status !== 'closed' && item.status !== 'cancelled') : false;

  return <div className="app-shell workshop-shell">
    <aside className="sidebar"><a className="brand-lockup" href="#workshop" onClick={event => { event.preventDefault(); navigate('dashboard'); }}><div className="brand-symbol">D<span/></div><div><strong>DAKZO<span>AUTO</span></strong><small>{t('workshop')}</small></div></a><div className="workspace-label">{t('workshop')}</div><nav aria-label={t('navigation')}>{sections.filter(item => !item.finance || canReadFinance).map(item => <button key={item.section} type="button" disabled={saving || pending !== null && !(pendingRecovery && item.section === 'account') || (!session?.user && item.section !== 'account')} className={title === item.section ? 'active' : ''} onClick={() => navigate(item.section)} aria-current={title === item.section ? 'page' : undefined}><Icon name={item.icon}/><span>{t(item.section)}</span>{item.section === 'jobs' && validSnapshot && <em>{validSnapshot.jobs.filter(job => job.status !== 'closed' && job.status !== 'cancelled').length}</em>}</button>)}</nav><div className="sidebar-bottom"><div className="prototype-card"><Icon name="shield"/><strong>{t('savedOnServer')}</strong><p>{t('connectionRequired')}</p></div><button type="button" className="reset-button" disabled={locked} onClick={onDemo}>{t('openDemo')}</button><button type="button" className="account account-link" disabled={locked} onClick={() => navigate('account')}><div className="avatar">{session?.user?.displayName.slice(0, 1) ?? 'D'}</div><div><strong dir="auto">{session?.user?.displayName ?? t('account')}</strong><small>{validSnapshot ? t(validSnapshot.role) : t('accountHint')}</small></div></button></div></aside>
    <div className="main-shell"><header className="topbar"><div className="breadcrumb"><span>DAKZO</span><span>/</span><strong>{t(title)}</strong></div><div className="topbar-actions"><button type="button" className="workshop-demo-button" disabled={locked} onClick={onDemo}>{t('openDemo')}</button><label className="language-control"><span className="sr-only">{t('language')}</span><select aria-label={t('language')} value={locale} onChange={event => setLocale(event.currentTarget.value as Locale)}><option value="en">EN</option><option value="fr">FR</option><option value="ar">العربية</option></select></label><div className="topbar-avatar">{session?.user?.displayName.slice(0, 1) ?? 'D'}</div></div></header>
      <div className="workshop-connection-bar"><span><span className="demo-dot"/>{t('savedOnServer')}</span><span>{t('connectionRequired')}</span></div>
      <main>
        <div className="page-heading"><div><span className="eyebrow muted">{t('workshop')}</span><h1>{t(title)}</h1><p>{t(subtitles[title])}</p></div>{!showAccounts && createAllowed && <button type="button" className="button primary" disabled={locked || status !== 'ready' || prerequisiteMissing} onClick={() => open({ kind: 'editor', entity: createAction.entity })}><Icon name="plus"/>{t(createAction.label)}</button>}</div>
        {!showAccounts && garage && <div className="workshop-toolbar"><label><span>{t('selectedGarage')}</span><select aria-label={t('selectedGarage')} value={garage.id} disabled={locked} onChange={event => { loadGeneration.current++; setSnapshot(null); setDialog(null); setSelectedId(event.currentTarget.value); setSection('dashboard'); }}>{session!.garages.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><div><span className="badge neutral">USD</span>{validSnapshot && <span className="badge ready">{t(validSnapshot.role)}</span>}<button type="button" className="button secondary small" disabled={locked} onClick={() => void refresh()}>{t('refresh')}</button></div></div>}
        {pendingRecovery && pending && <div className="workshop-notice is-error" role="alert"><p>{t('unresolvedSave')}</p>{canResumeWorkshopOperation(pending, operationActor.current, session) && <button type="button" className="button primary small" disabled={saving || refreshing} onClick={retry}>{t('retryOriginal')}</button>}</div>}
        {notice && !showAccounts && <div className={'workshop-notice ' + (notice.error ? 'is-error' : 'is-success')} role={notice.error ? 'alert' : 'status'}><p>{t(notice.key)}</p>{pending && !dialogVisible && <button type="button" className="button primary small" disabled={saving} onClick={retry}>{t('retrySaved')}</button>}</div>}
        {!sessionReady || saving && showAccounts ? <section className="panel workshop-loading" role="status">{t('loading')}</section> : showAccounts ? <AccountPage locale={locale} api={accountApi} onSessionChange={receiveSession} onOpenWorkshop={id => { if (operation.current) return; if (id) setSelectedId(id); navigate('dashboard'); }}/>
          : status === 'loading' ? <section className="panel workshop-loading" role="status">{t('loadingRecords')}</section>
          : status === 'unavailable' || !validSnapshot ? <section className="panel workshop-unavailable"><h2>{t('unavailable')}</h2><p>{t('unavailableBody')}</p><button type="button" className="button primary" disabled={locked} onClick={() => void refresh()}>{t('retry')}</button></section>
          : section === 'diagnostics' ? <WorkshopDiagnostics key={requestScope} api={diagnosticsApi} data={validSnapshot} locale={locale}/>
          : <>{!['dashboard', 'history', 'diagnostics', 'coding'].includes(section) && <div className="workshop-filters"><label className="search-control"><Icon name="search"/><input aria-label={t('search')} placeholder={t('search')} value={query} onChange={event => setQuery(event.currentTarget.value)}/></label>{['customers', 'vehicles', 'inventory'].includes(section) && <label className="workshop-checkbox"><input type="checkbox" checked={includeArchived} onChange={event => setIncludeArchived(event.currentTarget.checked)}/><span>{t('showArchived')}</span></label>}</div>}{section === 'dashboard' && garageId && <GarageSetup snapshot={validSnapshot} garageId={garageId} locale={locale} busy={locked} onNavigate={navigate}/>}<WorkshopContent key={validSnapshot.garageId} api={api} data={validSnapshot} locale={locale} section={section} query={query} includeArchived={includeArchived} busy={locked} onOpen={open} onNavigate={navigate} onDemo={onDemo}/></>}
        <footer className="page-footer"><span>DAKZO Auto · {t('workshop')}</span><span>{validSnapshot && !showAccounts ? t('lastUpdated', { time: dateLabel(validSnapshot.capturedAt, locale) }) : t('accountHint')}</span></footer>
      </main>
    </div>
    {dialogVisible && dialog && validSnapshot && <WorkshopDialogs key={JSON.stringify(dialog)} api={api} data={validSnapshot} locale={locale} garageName={garage!.name} dialog={dialog} busy={saving} pending={pending !== null} errorCode={dialogError} onRetry={retry} onClose={() => { if (!saving && !operation.current) { setDialog(null); setDialogError(null); } }} onOpen={open} onCommand={command}/>}
  </div>;
}
