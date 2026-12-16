import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, AppState, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Crypto from 'expo-crypto';
import { formatUsd, type Locale } from '@dakzo/core';
import { supportsAutomaticDraftSync, type MobileController } from './src/mobile-controller.ts';
import { createNativeController } from './src/native-runtime.ts';
import { mobileMessage, mobileText, type CopyKey } from './src/mobile-i18n.ts';
import { failureCode } from './src/errors.ts';
import { captureConflictReview, localDateInput, projectRecords, recordLabel, relatedLabel, reviewedConflictVersion, valuesForForm, type ConflictReview, type RecordRow } from './src/mobile-view-model.ts';
import type { DraftEntity, DraftInput, LocalDraft } from './src/storage/types.ts';
import { Button, Choice, Field, Sheet, s } from './src/native-components.tsx';
import AdapterScreen from './AdapterScreen.tsx';
import type { DiagnosticAdapterController } from './src/adapter/contracts.ts';
import { createNativeAdapterController } from './src/adapter/native-controller.ts';
import { adapterText } from './src/adapter/adapter-i18n.ts';
import DiagnosticsScreen from './DiagnosticsScreen.tsx';
import { DiagnosticsController } from './src/diagnostics/controller.ts';
import type { DiagnosticsControllerView } from './src/diagnostics/contracts.ts';
import { diagnosticText } from './src/diagnostics/diagnostics-i18n.ts';

type Screen = 'home' | DraftEntity | 'inventory' | 'finance' | 'history' | 'drafts' | 'account' | 'adapter' | 'diagnostics';
type Editor = { entity: DraftEntity; kind: 'create' | 'update'; draftId?: string; recordId?: string; baseVersion?: number; values: Record<string, string>; conflict: boolean; review: ConflictReview | null };
type Props = { controller?: MobileController; adapterController?: DiagnosticAdapterController; diagnosticsController?: DiagnosticsControllerView; autoStart?: boolean; manageLifecycle?: boolean; onDemo?: () => void };

export default function NativeApp({ controller: suppliedController, adapterController: suppliedAdapterController, diagnosticsController: suppliedDiagnosticsController, autoStart = true, manageLifecycle = true, onDemo }: Props) {
  const [controller] = useState(() => suppliedController ?? createNativeController());
  const [adapterController] = useState(() => suppliedAdapterController ?? createNativeAdapterController(controller));
  const [diagnosticsController] = useState(() => suppliedDiagnosticsController ?? new DiagnosticsController({ mobile: controller, adapter: adapterController, randomUUID: () => Crypto.randomUUID() }));
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [screen, setScreen] = useState<Screen>('home'); const [query, setQuery] = useState('');
  const [server, setServer] = useState(''); const [showServer, setShowServer] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'invite'>('login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [name, setName] = useState(''); const [garageName, setGarageName] = useState('');
  const [inviteGarage, setInviteGarage] = useState(''); const [inviteToken, setInviteToken] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null); const [reviewId, setReviewId] = useState<string | null>(null); const [formError, setFormError] = useState<string | null>(null);
  const mounted = useRef(true); const t = (key: CopyKey) => mobileText(state.locale, key); const rtl = state.locale === 'ar';
  const busy = state.busy !== null; const garage = controller.selectedGarage(); const active = !!state.session?.user && ['online', 'offline'].includes(state.phase);
  const mayUseAdapter = active && !!garage?.permissions.includes('diagnostics:run');
  const mayReadDiagnostics = active && !!garage?.permissions.includes('diagnostics:read');
  const rows = Object.fromEntries((['customers', 'vehicles', 'appointments', 'jobs'] as const).map(entity => [entity, projectRecords(state.snapshot, state.drafts, entity)])) as Record<DraftEntity, RecordRow[]>;
  const pendingDrafts = state.drafts.filter(draft => draft.state !== 'applied').sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const reviewDraft = state.drafts.find(draft => draft.id === reviewId) ?? null;
  const run = (action: () => Promise<unknown>) => { void action().catch(() => { /* Controller publishes bounded, localized errors. */ }); };
  const message = (code: string) => mobileMessage(state.locale, code);
  const rowStyle = rtl ? s.rtlRow : undefined; const textStyle = rtl ? s.rtlText : undefined;
  const when = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(state.locale === 'ar' ? 'ar-LB' : state.locale === 'fr' ? 'fr-FR' : 'en-US') : '—';
  const statusText = (value: unknown, entity?: string) => value === 'ready' && entity === 'jobs' ? t('readyJob') : mobileMessage(state.locale, String(value));
  const mayWrite = (entity: DraftEntity) => !!garage?.permissions.includes(({ customers: 'customers:write', vehicles: 'vehicles:write', appointments: 'appointments:write', jobs: 'jobs:write' })[entity]);

  useEffect(() => {
    mounted.current = true;
    if (autoStart) run(() => controller.start());
    if (manageLifecycle) adapterController.setForeground(AppState.currentState !== 'background');
    const subscription = manageLifecycle ? AppState.addEventListener('change', next => {
      if (next === 'active') { adapterController.setForeground(true); run(async () => { await controller.resume(); await controller.syncPendingDraft(); }); }
      else if (next === 'background') adapterController.setForeground(false);
    }) : null;
    const retryTimer = manageLifecycle ? setInterval(() => {
      if (AppState.currentState === 'active') run(() => controller.syncPendingDraft());
    }, 30_000) : null;
    return () => {
      if (retryTimer !== null) clearInterval(retryTimer);
      mounted.current = false; subscription?.remove();
      void (async () => {
        if (!suppliedDiagnosticsController) await diagnosticsController.dispose();
        if (!suppliedAdapterController) await adapterController.dispose();
        if (!suppliedController) await controller.dispose();
      })().catch(() => { /* Native cleanup is handled by the controllers. */ });
    };
  }, [controller, adapterController, diagnosticsController, autoStart, manageLifecycle, suppliedController, suppliedAdapterController, suppliedDiagnosticsController]);
  useEffect(() => { if (state.origin) setServer(state.origin); }, [state.origin]);
  useEffect(() => { setEditor(null); setReviewId(null); setQuery(''); setScreen('home'); setPassword(''); setInviteToken(''); }, [state.session?.user?.id, state.selectedGarageId]);
  useEffect(() => { if (!active) { setEditor(null); setReviewId(null); } }, [active]);
  useEffect(() => { if (!mayUseAdapter && screen === 'adapter') setScreen('home'); }, [mayUseAdapter, screen]);
  useEffect(() => { if (!mayReadDiagnostics && screen === 'diagnostics') setScreen('home'); }, [mayReadDiagnostics, screen]);

  const languages = <View style={[s.languages, rowStyle]}>{(['en', 'fr', 'ar'] as Locale[]).map(locale => <Pressable key={locale} testID={'language-' + locale} accessibilityRole="button" accessibilityLabel={locale === 'ar' ? 'العربية' : locale === 'fr' ? 'Français' : 'English'} accessibilityState={{ selected: state.locale === locale, disabled: busy }} disabled={busy} onPress={() => run(() => controller.setLocale(locale))} style={[s.languageButton, state.locale === locale && s.languageActive]}><Text style={[s.languageText, state.locale === locale && s.languageSelected]}>{locale === 'ar' ? 'العربية' : locale.toUpperCase()}</Text></Pressable>)}</View>;
  const notice = state.notice ? <View accessibilityLiveRegion="polite" testID="mobile-notice" style={[s.notice, state.notice.kind === 'error' && s.errorNotice]}><Text style={[s.body, textStyle]}>{message(state.notice.code)}</Text></View> : null;

  function openEditor(entity: DraftEntity, row?: RecordRow, conflicted = false) {
    const draft = row?.draft?.state !== 'applied' ? row?.draft : null; const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(row?.values ?? {})) values[key] = value == null ? '' : String(value);
    if (entity === 'appointments') {
      const start = values.startsAt || new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000).toISOString();
      values.startsAt = localDateInput(start); values.endsAt = localDateInput(values.endsAt || new Date(Date.parse(start) + 3_600_000).toISOString());
    }
    const kind = draft?.kind ?? (row ? 'update' : 'create');
    if (entity === 'jobs' && kind === 'update') values.status ||= 'inspection';
    setFormError(null); setReviewId(null);
    const recordId = draft?.recordId ?? row?.id;
    const review = conflicted ? captureConflictReview(state.snapshot, entity, recordId) : null;
    setEditor({ entity, kind, ...(draft ? { draftId: draft.id } : {}), ...(kind === 'update' ? { recordId, baseVersion: review?.version ?? draft?.baseVersion ?? row!.version ?? 1 } : {}), values, conflict: conflicted, review });
  }
  function editDraft(draft: LocalDraft) {
    const row = rows[draft.entity].find(item => item.draft?.id === draft.id);
    openEditor(draft.entity, row ?? { id: draft.recordId ?? draft.localId!, version: draft.baseVersion, values: draft.values, draft, archived: false, server: draft.kind === 'update' }, draft.state === 'conflict');
  }
  async function saveEditor() {
    if (!editor || !garage || busy) return;
    try {
      let values = valuesForForm(editor.entity, editor.values, editor.kind, garage.role === 'technician');
      if (editor.entity === 'vehicles' && editor.kind === 'update') {
        const baseVersion = editor.review?.version ?? editor.baseVersion;
        const original = state.snapshot?.vehicles.find(vehicle => vehicle.id === editor.recordId && vehicle.version === baseVersion);
        if (original && typeof values.notes === 'string' &&
          values.customerId === original.customerId && values.make === original.make && values.model === original.model &&
          values.modelYear === original.modelYear && values.vin === original.vin &&
          values.registrationNumber === original.registrationNumber) values = { notes: values.notes };
      }
      if (editor.conflict) {
        if (state.phase !== 'online') { setFormError('refresh_before_review'); return; }
        const version = reviewedConflictVersion(state.snapshot, editor.entity, editor.review);
        await controller.resolveConflict(editor.draftId!, values, version);
      } else {
        const input: DraftInput = { garageId: garage.id, entity: editor.entity, kind: editor.kind, values, ...(editor.draftId ? { id: editor.draftId } : {}), ...(editor.kind === 'update' ? { recordId: editor.recordId, baseVersion: editor.baseVersion } : {}) };
        await controller.saveDraft(input);
      }
      if (mounted.current) { setEditor(null); setScreen('drafts'); setQuery(''); setReviewId(null); }
    } catch (error) { setFormError(failureCode(error)); }
  }
  function confirmDiscard(draft: LocalDraft) {
    Alert.alert(t('discard'), t('discardHelp'), [{ text: t('cancel'), style: 'cancel' }, { text: t('discard'), style: 'destructive', onPress: () => run(async () => { await controller.discardDraft(draft.id); setReviewId(null); }) }]);
  }
  function confirmSignOut(forget = false) {
    Alert.alert(forget ? t('forget') : t('signOut'), (forget ? t('forgetHelp') + '\n\n' : '') + t('signOutHelp') + '\n\n' + t('pending') + ': ' + pendingDrafts.length, [{ text: t('cancel'), style: 'cancel' }, { text: t('confirm'), style: 'destructive', onPress: () => run(() => controller.signOut(forget)) }]);
  }
  const labelFor = (entity: DraftEntity, value: unknown) => relatedLabel(rows[entity], state.drafts, value, entity) || t('none');
  const linkedChoices = (entity: DraftEntity) => rows[entity].filter(row => !row.archived && !(entity === 'jobs' && ['closed', 'cancelled'].includes(String(row.values.status)))).map(row => ({ value: row.id, label: recordLabel(entity, row.values) + (row.draft && row.draft.state !== 'applied' ? ' · ' + t('localOnly') : '') }));

  function renderRecords(entity: DraftEntity) {
    const visible = rows[entity].filter(row => !query || Object.values(row.values).join(' ').toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    return <View style={s.stack}><View style={[s.titleRow, rowStyle]}><Text accessibilityRole="header" style={[s.heading, s.flex, textStyle]}>{t(entity)}</Text>{mayWrite(entity) ? <Button id={'add-' + entity} disabled={busy} onPress={() => openEditor(entity)}>{t('add')}</Button> : null}</View><Field label={t('search')} value={query} onChange={setQuery} id="records-search" rtl={rtl} maxLength={160} />{visible.length === 0 ? <Text style={[s.help, textStyle]}>{t('noRecords')}</Text> : visible.map(row => {
      const cachedRecord = state.snapshot?.[entity].find(record => record.id === row.id);
      const needsRefresh = row.draft?.state === 'applied' && (!cachedRecord || cachedRecord.version !== row.version);
      const editable = !needsRefresh && mayWrite(entity) && !row.archived && !(entity === 'jobs' && ['closed', 'cancelled'].includes(String(row.values.status))) && !(entity === 'appointments' && row.values.status && row.values.status !== 'booked') && (!row.draft || ['local', 'ready', 'rejected', 'conflict', 'applied'].includes(row.draft.state));
      return <View key={row.id} style={s.card} testID={'record-' + row.id}><Text style={[s.cardTitle, textStyle]}>{recordLabel(entity, row.values) || t(entity)}</Text>{row.draft && row.draft.state !== 'applied' ? <Text style={[s.localTag, textStyle]}>{t('localOnly')} · {t(row.draft.state)}</Text> : null}{row.archived ? <Text style={[s.localTag, textStyle]}>{t('archived')}</Text> : null}{row.draft?.state === 'applied' ? <Text style={[s.localTag, textStyle]}>{t('applied')}</Text> : null}{needsRefresh ? <Text style={[s.help, textStyle]}>{t('refreshToEdit')}</Text> : null}
        {entity === 'customers' ? <><Text style={[s.body, textStyle]}>{[row.values.phone, row.values.email].filter(Boolean).join(' · ') || '—'}</Text><Text style={[s.body, textStyle]}>{String(row.values.notes ?? '')}</Text></> : null}
        {entity === 'vehicles' ? <><Text style={[s.body, textStyle]}>{t('customerId')}: {labelFor('customers', row.values.customerId)}</Text><Text style={[s.body, textStyle]}>{t('registrationNumber')}: {String(row.values.registrationNumber || '—')}</Text><Text style={s.mono}>VIN: {String(row.values.vin || '—')}</Text><Text style={[s.body, textStyle]}>{String(row.values.notes ?? '')}</Text></> : null}
        {entity === 'jobs' ? <><Text style={[s.body, textStyle]}>{labelFor('vehicles', row.values.vehicleId)}</Text><Text style={[s.status, textStyle]}>{statusText(row.values.status ?? 'inspection', 'jobs')}</Text><Text style={[s.body, textStyle]}>{t('assignedUserId')}: {state.snapshot?.assignees.find(assignee => assignee.userId === row.values.assignedUserId)?.displayName ?? t('none')}</Text><Text style={[s.body, textStyle]}>{String(row.values.complaint ?? '')}</Text><Text style={[s.body, textStyle]}>{String(row.values.notes ?? '')}</Text></> : null}
        {entity === 'appointments' ? <><Text style={[s.body, textStyle]}>{labelFor('vehicles', row.values.vehicleId)}</Text><Text style={[s.body, textStyle]}>{when(row.values.startsAt)} → {when(row.values.endsAt)}</Text><Text style={[s.status, textStyle]}>{statusText(row.values.status ?? 'booked')}</Text>{row.values.jobId ? <Text style={[s.body, textStyle]}>{t('jobId')}: {labelFor('jobs', row.values.jobId)}</Text> : null}</> : null}
        {editable ? <Button secondary disabled={busy} id={'edit-' + row.id} onPress={() => row.draft && row.draft.state !== 'applied' ? setReviewId(row.draft.id) : openEditor(entity, row)}>{row.draft && row.draft.state !== 'applied' ? t('review') : t('edit')}</Button> : null}
      </View>;
    })}</View>;
  }
  function renderInventory() {
    return <View style={s.stack}><Text style={[s.heading, textStyle]}>{t('inventory')}</Text><Text style={[s.help, textStyle]}>{t('inventoryRead')}</Text>{state.snapshot?.parts.map(part => <View key={part.id} style={s.card}><Text style={[s.cardTitle, textStyle]}>{part.name}</Text><Text style={s.mono}>{part.sku}</Text><Text style={[s.body, textStyle]}>{t('quantity')}: {part.quantity} · {t('minimum')}: {part.minimumQuantity}</Text><Text style={[s.body, textStyle]}>{t('unitPrice')}: {formatUsd(part.unitPriceCents, state.locale)}</Text>{part.archivedAt ? <Text style={[s.localTag, textStyle]}>{t('archived')}</Text> : null}</View>)}<Text style={[s.subheading, textStyle]}>{t('stockMovements')}</Text>{state.snapshot?.stockMovements.map(movement => <View key={movement.id} style={s.card}><Text style={[s.body, textStyle]}>{state.snapshot?.parts.find(part => part.id === movement.partId)?.name} · {movement.delta > 0 ? '+' : ''}{movement.delta}</Text><Text style={[s.body, textStyle]}>{movement.reason}</Text><Text style={[s.help, textStyle]}>{when(movement.recordedAt)}{movement.reversedById ? ' · ' + t('reversed') : ''}</Text></View>)}{!state.snapshot?.parts.length ? <Text style={[s.help, textStyle]}>{t('noRecords')}</Text> : null}</View>;
  }
  function renderFinance() {
    const finance = garage?.permissions.includes('invoices:read') ? state.snapshot?.finance : null;
    if (!finance) return <Text style={[s.help, textStyle]}>{garage?.permissions.includes('invoices:read') ? t('noSnapshot') : t('permission_denied')}</Text>;
    return <View style={s.stack}>{(['estimates', 'invoices'] as const).map(kind => <View key={kind} style={s.stack}><Text style={[s.heading, textStyle]}>{t(kind)}</Text>{finance[kind].map(document => <View key={document.id} style={s.card}><Text style={[s.cardTitle, textStyle]}>{document.reference}</Text><Text style={[s.status, textStyle]}>{statusText(document.status)}</Text>{'customerSnapshot' in document && document.customerSnapshot ? <Text style={[s.body, textStyle]}>{document.customerSnapshot.displayName}</Text> : null}<Text style={[s.body, textStyle]}>{labelFor('jobs', document.jobId)}</Text>{document.lines.map(line => <View key={line.id} style={[s.line, rowStyle]}><Text style={[s.body, s.flex, textStyle]}>{line.description} × {line.quantity}</Text><Text style={s.body}>{formatUsd(line.quantity * line.unitPriceCents, state.locale)}</Text></View>)}<Text style={[s.cardTitle, textStyle]}>{t('total')}: {formatUsd(document.totalCents, state.locale)}</Text>{'paidCents' in document ? <><Text style={[s.body, textStyle]}>{t('paid')}: {formatUsd(document.paidCents, state.locale)}</Text><Text style={[s.body, textStyle]}>{t('balance')}: {formatUsd(document.balanceCents, state.locale)}</Text></> : null}{document.voidReason ? <Text style={[s.body, textStyle]}>{document.voidReason}</Text> : null}</View>)}{!finance[kind].length ? <Text style={[s.help, textStyle]}>{t('noRecords')}</Text> : null}</View>)}<Text style={[s.heading, textStyle]}>{t('payments')}</Text>{finance.payments.map(payment => <View key={payment.id} style={s.card}><Text style={[s.cardTitle, textStyle]}>{formatUsd(payment.amountCents, state.locale)} · {finance.invoices.find(invoice => invoice.id === payment.invoiceId)?.reference}</Text><Text style={[s.body, textStyle]}>{statusText(payment.method)} · {payment.reference}</Text><Text style={[s.help, textStyle]}>{when(payment.recordedAt)}</Text>{payment.reversalId ? <Text style={[s.localTag, textStyle]}>{t('reversed')}: {finance.paymentReversals.find(reversal => reversal.id === payment.reversalId)?.reason}</Text> : null}</View>)}</View>;
  }
  function renderDrafts() {
    const all = [...pendingDrafts, ...state.drafts.filter(draft => draft.state === 'applied').sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))];
    return <View style={s.stack}><Text style={[s.heading, textStyle]}>{t('drafts')}</Text><Text style={[s.help, textStyle]}>{t('offlineHelp')}</Text>{!all.length ? <Text style={[s.body, textStyle]}>{t('noRecords')}</Text> : null}{all.map((draft, index) => <View key={draft.id} style={s.card}><Text style={[s.cardTitle, textStyle]}>{t(draft.entity)} · {t(draft.kind)}</Text><Text style={[s.body, textStyle]}>{recordLabel(draft.entity, draft.values)}</Text><Text style={[s.localTag, textStyle]}>{t(draft.state)}{draft.accessBlocked ? ' · ' + t('blocked') : ''}</Text>{draft.dependencies.length ? <Text style={[s.help, textStyle]}>{t('dependencies')}</Text> : null}<Button secondary id={index === 0 ? 'draft-review-first' : 'draft-review-' + draft.id} onPress={() => setReviewId(draft.id)}>{t('review')}</Button></View>)}</View>;
  }
  function renderAccount() {
    return <View style={s.stack}><Text style={[s.heading, textStyle]}>{t('account')}</Text><View style={s.card}><Text style={[s.cardTitle, textStyle]}>{state.session?.user?.displayName}</Text><Text style={s.body}>{state.session?.user?.email}</Text><Text style={s.help}>{state.origin}</Text><Text style={[s.help, textStyle]}>{t('expiry')}: {when(state.session?.expiresAt)}</Text></View><Text style={[s.subheading, textStyle]}>{t('invitation')}</Text><Field label={t('garageId')} value={inviteGarage} onChange={setInviteGarage} id="invite-garage" rtl={rtl} maxLength={36} /><Field label={t('invitationToken')} value={inviteToken} onChange={setInviteToken} id="invite-token" rtl={rtl} secure maxLength={256} /><Button disabled={busy || state.phase !== 'online' || !inviteGarage || !inviteToken} onPress={() => run(async () => { try { await controller.acceptInvitation(inviteGarage.trim(), inviteToken.trim()); } finally { setInviteToken(''); } })}>{t('join')}</Button><Text style={[s.help, textStyle]}>{t('webActions')}</Text>{mayReadDiagnostics ? <Button secondary onPress={() => setScreen('diagnostics')}>{diagnosticText(state.locale, 'title')}</Button> : null}<Button disabled={busy} danger onPress={() => confirmSignOut(false)} id="sign-out">{t('signOut')}</Button><Button disabled={busy} secondary onPress={() => confirmSignOut(true)} id="forget-device">{t('forget')}</Button></View>;
  }
  const nav: Screen[] = ['home', 'customers', 'vehicles', ...(mayUseAdapter ? ['adapter' as const] : []), ...(mayReadDiagnostics ? ['diagnostics' as const] : []), 'appointments', 'jobs', 'inventory', ...(garage?.permissions.includes('invoices:read') ? ['finance' as const] : []), 'history', 'drafts', 'account'];

  const navLabel = (item: Screen) => item === 'adapter' ? adapterText(state.locale, 'title') : item === 'diagnostics' ? diagnosticText(state.locale, 'title') : t(item);

  const auth = <View style={s.stack}><Text accessibilityRole="header" style={[s.heading, textStyle]}>{state.phase === 'configure' || showServer ? t('setup') : t('signIn')}</Text>{notice}{state.phase === 'configure' || showServer ? <><Text style={[s.help, textStyle]}>{t('serverHelp')}</Text><Field label={t('server')} value={server} onChange={setServer} id="server-origin" rtl={rtl} keyboard="url" maxLength={2048} /><Button id="server-connect" disabled={busy || !server} onPress={() => run(async () => { await controller.configure(server); setShowServer(false); })}>{t('connect')}</Button></> : <>
    {['locked', 'unavailable'].includes(state.phase) ? <View style={s.notice}><Text style={[s.cardTitle, textStyle]}>{t('unavailable')}</Text><Text style={[s.help, textStyle]}>{t('unavailableHelp')}</Text></View> : null}
    <Text style={s.help}>{state.origin}</Text><Field label={t('email')} value={email} onChange={setEmail} id="auth-email" rtl={rtl} keyboard="email-address" maxLength={254} /><Field label={t('password')} value={password} onChange={setPassword} id="auth-password" rtl={rtl} secure maxLength={200} />{authMode !== 'login' ? <><Field label={t('displayName')} value={name} onChange={setName} id="auth-name" rtl={rtl} maxLength={120} />{authMode === 'register' ? <Field label={t('garageName')} value={garageName} onChange={setGarageName} id="auth-garage-name" rtl={rtl} maxLength={160} /> : <><Field label={t('garageId')} value={inviteGarage} onChange={setInviteGarage} id="auth-invite-garage" rtl={rtl} maxLength={36} /><Field label={t('invitationToken')} value={inviteToken} onChange={setInviteToken} id="auth-invite-token" rtl={rtl} secure maxLength={256} /></>}<Text style={[s.help, textStyle]}>{t('registerHelp')}</Text></> : null}
    <Button id="auth-submit" disabled={busy || !email || !password || authMode !== 'login' && (!name || authMode === 'register' && !garageName || authMode === 'invite' && (!inviteGarage || !inviteToken))} onPress={() => run(async () => { try { if (authMode === 'login') await controller.login(email, password); else await controller.register({ email: email.trim(), password, displayName: name.trim(), locale: state.locale, ...(authMode === 'register' ? { garageName: garageName.trim() } : { invitation: { garageId: inviteGarage.trim(), token: inviteToken.trim() } }) }); } finally { setPassword(''); setInviteToken(''); } })}>{authMode === 'login' ? t('signIn') : t('createAccount')}</Button>
    {authMode !== 'login' ? <Button secondary disabled={busy} onPress={() => setAuthMode('login')}>{t('signIn')}</Button> : <>{state.session?.registrationEnabled ? <Button secondary disabled={busy} onPress={() => setAuthMode('register')}>{t('createAccount')}</Button> : null}<Button secondary disabled={busy} onPress={() => setAuthMode('invite')}>{t('invitation')}</Button></>}
    <Button secondary disabled={busy} onPress={() => { if (['locked', 'unavailable'].includes(state.phase)) confirmSignOut(true); else setShowServer(true); }}>{t('changeServer')}</Button>{['locked', 'unavailable'].includes(state.phase) ? <Button secondary disabled={busy} onPress={() => confirmSignOut(true)}>{t('forget')}</Button> : null}
  </>}{onDemo ? <View style={s.card}><Text style={[s.help, textStyle]}>{t('demoHelp')}</Text><Button secondary onPress={onDemo} id="open-demo">{t('demo')}</Button></View> : null}</View>;

  const editorContent = editor ? <Sheet title={t(editor.entity) + ' · ' + t(editor.kind)} close={() => { if (!busy) setEditor(null); }} rtl={rtl} closeText={t('cancel')}><Text style={[s.help, textStyle]}>{t('localOnly')}</Text>{formError ? <View style={s.errorNotice}><Text style={[s.body, textStyle]}>{message(formError)}</Text></View> : null}
    {editor.conflict ? <View style={s.notice}><Text style={[s.body, textStyle]}>{t('conflictHelp')}</Text><Text style={[s.subheading, textStyle]}>{t('serverValues')}</Text>{Object.entries(editor.review?.values ?? {}).filter(([key]) => Object.hasOwn(editor.values, key) && !['createdAt', 'updatedAt', 'id', 'version'].includes(key)).map(([key, value]) => <Text key={key} style={[s.body, textStyle]}>{mobileMessage(state.locale, key)}: {String(value ?? '—')}</Text>)}</View> : null}
    {(() => {
      const set = (key: string, value: string) => setEditor(current => current ? { ...current, values: { ...current.values, [key]: value, ...(key === 'vehicleId' ? { jobId: '' } : {}) } } : null);
      const field = (key: CopyKey, options: { multiline?: boolean; keyboard?: 'default' | 'email-address' | 'phone-pad' | 'number-pad'; hint?: string; max?: number } = {}) => <Field key={key} label={t(key)} value={editor.values[key] ?? ''} onChange={value => set(key, value)} id={'field-' + key} rtl={rtl} multiline={options.multiline} keyboard={options.keyboard} hint={options.hint} maxLength={options.max} />;
      const choice = (key: CopyKey, choices: { value: string; label: string }[]) => <Choice key={key} label={t(key)} value={state.drafts.find(draft => draft.localId === editor.values[key])?.result?.id ?? editor.values[key] ?? ''} choices={choices} onChange={value => set(key, value)} rtl={rtl} id={'field-' + key} none={t('choose')} disabled={busy} />;
      const none = { value: '', label: t('none') };
      if (editor.entity === 'customers') return <>{field('displayName', { max: 160 })}{field('email', { keyboard: 'email-address', max: 254 })}{field('phone', { keyboard: 'phone-pad', max: 80 })}{field('notes', { multiline: true })}</>;
      if (editor.entity === 'vehicles') return <>{choice('customerId', linkedChoices('customers'))}{field('make', { max: 80 })}{field('model', { max: 120 })}{field('modelYear', { keyboard: 'number-pad', max: 4 })}{field('vin', { max: 17 })}{field('registrationNumber', { max: 80 })}{field('notes', { multiline: true })}</>;
      if (editor.entity === 'jobs') return <>{garage?.role !== 'technician' || editor.kind === 'create' ? choice('vehicleId', linkedChoices('vehicles')) : <Text style={[s.body, textStyle]}>{labelFor('vehicles', editor.values.vehicleId)}</Text>}{garage?.role !== 'technician' ? choice('assignedUserId', [none, ...(state.snapshot?.assignees.filter(assignee => assignee.role !== 'viewer').map(assignee => ({ value: assignee.userId, label: assignee.displayName })) ?? [])]) : null}{editor.kind === 'update' ? choice('status', ['inspection', 'working', 'ready'].map(value => ({ value, label: statusText(value, 'jobs') }))) : null}{field('complaint', { multiline: true })}{field('notes', { multiline: true })}</>;
      const vehicle = editor.values.vehicleId;
      const jobChoices = linkedChoices('jobs').filter(item => { const row = rows.jobs.find(job => job.id === item.value); const parent = state.drafts.find(draft => draft.localId === row?.values.vehicleId)?.result?.id ?? row?.values.vehicleId; const selected = state.drafts.find(draft => draft.localId === vehicle)?.result?.id ?? vehicle; return parent === selected; });
      return <>{choice('vehicleId', linkedChoices('vehicles'))}{choice('jobId', [none, ...jobChoices])}{field('startsAt', { hint: t('dateHelp'), max: 16 })}{field('endsAt', { hint: t('dateHelp'), max: 16 })}{field('service', { multiline: true, max: 1000 })}</>;
    })()}<Button id="save-local" disabled={busy || editor.conflict && state.phase !== 'online'} onPress={() => { void saveEditor(); }}>{editor.conflict ? t('keepReviewed') : t('saveLocal')}</Button></Sheet> : null;

  return <SafeAreaView style={s.safe}><StatusBar style="dark" /><View style={[s.header, rowStyle]}><View style={s.flex}><Text style={[s.brand, textStyle]}>DAKZO <Text style={s.brandLight}>AUTO</Text></Text><Text style={[s.tagline, textStyle]}>{t('tagline')}</Text></View>{languages}</View><KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}><ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={s.page} testID={active ? 'mobile-workspace' : 'mobile-auth'}>
    {busy ? <View style={[s.busy, rowStyle]}><ActivityIndicator color="#0B7768" /><Text style={[s.help, textStyle]}>{t('refreshing')}</Text></View> : null}{state.phase === 'starting' ? <View style={s.stack}>{notice}<ActivityIndicator color="#0B7768" />{state.notice ? <Button secondary onPress={() => run(() => controller.start())}>{t('refresh')}</Button> : null}</View> : !active ? auth : <View style={s.stack}>
      <View style={s.card}><View style={[s.line, rowStyle]}><View style={s.flex}><Text style={[s.cardTitle, textStyle]}>{garage?.name ?? t('noGarage')}</Text><Text testID={`records-status-${state.phase}`} accessibilityLiveRegion="polite" style={[s.status, textStyle]}>{t(state.phase === 'online' ? 'online' : 'offline')}{garage ? ' · ' + t(garage.role) : ''}</Text></View><Text style={s.currency}>USD</Text></View>{state.session!.garages.length > 1 ? <Choice label={t('selectGarage')} value={state.selectedGarageId ?? ''} choices={state.session!.garages.map(item => ({ value: item.id, label: item.name }))} onChange={value => run(() => controller.selectGarage(value))} rtl={rtl} id="garage-select" none={t('choose')} disabled={busy} /> : null}<Text style={[s.help, textStyle]}>{t('lastVerified')}: {when(state.verifiedAt)}</Text>{state.snapshot ? <Text style={[s.help, textStyle]}>{t('capturedAt')}: {when(state.snapshot.capturedAt)}</Text> : null}<Text style={[s.help, textStyle]}>{t('expiry')}: {when(state.session?.expiresAt)}</Text><View style={[s.wrap, rowStyle]}><Button id="records-refresh" disabled={busy} onPress={() => run(async () => { await controller.refresh(); await controller.syncPendingDraft(); })}>{t('refresh')}</Button>{state.phase === 'online' ? <Button id="work-offline" secondary disabled={busy} onPress={() => run(() => controller.workOffline())}>{t('workOffline')}</Button> : null}</View></View>
      {notice}<View style={[s.nav, rowStyle]}>{nav.map(item => <Pressable key={item} testID={'nav-' + item} accessibilityRole="tab" accessibilityState={{ selected: screen === item }} accessibilityLabel={navLabel(item)} onPress={() => { setScreen(item); setQuery(''); }} style={[s.navItem, screen === item && s.navSelected]}><Text style={[s.navText, screen === item && s.navTextSelected, textStyle]}>{navLabel(item)}{item === 'drafts' && pendingDrafts.length ? ' (' + pendingDrafts.length + ')' : ''}</Text></Pressable>)}</View>
      {!state.snapshot && garage ? <Text style={[s.help, textStyle]}>{t('noSnapshot')}</Text> : null}{!garage && screen !== 'account' ? renderAccount() : screen === 'home' ? <><Text style={[s.heading, textStyle]}>{t('home')}</Text><View style={[s.metrics, rowStyle]}>{(['customers', 'vehicles', 'jobs', 'appointments'] as const).map(entity => <Pressable key={entity} accessibilityRole="button" accessibilityLabel={t(entity)} onPress={() => setScreen(entity)} style={s.metric}><Text style={s.metricValue}>{state.snapshot || rows[entity].length ? rows[entity].length : '—'}</Text><Text style={[s.help, textStyle]}>{t(entity)}</Text></Pressable>)}</View><Text style={[s.help, textStyle]}>{t('offlineHelp')}</Text><Button secondary onPress={() => setScreen('drafts')}>{t('drafts') + ' (' + pendingDrafts.length + ')'}</Button><Text style={[s.help, textStyle]}>{t('webActions')}</Text>{mayReadDiagnostics ? <Button secondary onPress={() => setScreen('diagnostics')}>{diagnosticText(state.locale, 'title')}</Button> : null}</> : ['customers', 'vehicles', 'jobs', 'appointments'].includes(screen) ? renderRecords(screen as DraftEntity) : screen === 'adapter' ? mayUseAdapter ? <AdapterScreen controller={adapterController} locale={state.locale} offline={state.phase === 'offline'} /> : null : screen === 'diagnostics' ? mayReadDiagnostics ? <DiagnosticsScreen controller={diagnosticsController} locale={state.locale} onOpenAdapter={() => setScreen('adapter')} /> : null : screen === 'inventory' ? renderInventory() : screen === 'finance' ? renderFinance() : screen === 'drafts' ? renderDrafts() : screen === 'account' ? renderAccount() : <><Text style={[s.heading, textStyle]}>{t('history')}</Text><Text style={[s.help, textStyle]}>{t('historyHelp')}</Text>{state.snapshot?.history.events.map(event => <View key={event.id} style={s.card}><Text style={[s.cardTitle, textStyle]}>{event.action}</Text><Text style={[s.body, textStyle]}>{event.actorName ?? '—'}</Text><Text style={[s.help, textStyle]}>{when(event.createdAt)}</Text></View>)}</>}
    </View>}
  </ScrollView></KeyboardAvoidingView>{active ? editorContent : null}{active && reviewDraft ? <Sheet title={t('review')} rtl={rtl} close={() => { if (!busy) setReviewId(null); }} closeText={t('close')}><View style={s.stack}><Text style={[s.heading, textStyle]}>{t(reviewDraft.entity)} · {t(reviewDraft.kind)}</Text><Text style={[s.localTag, textStyle]}>{t(reviewDraft.state)}</Text>{reviewDraft.accessBlocked ? <Text style={[s.help, textStyle]}>{t('blocked')}</Text> : null}{['uncertain', 'sending'].includes(reviewDraft.state) ? <View style={s.notice}><Text style={[s.body, textStyle]}>{t('uncertainHelp')}</Text></View> : null}{reviewDraft.errorCode ? <Text style={[s.help, textStyle]}>{message(reviewDraft.errorCode)}</Text> : null}{Object.entries(reviewDraft.values).map(([key, value]) => <View key={key} style={s.field}><Text style={[s.label, textStyle]}>{mobileMessage(state.locale, key)}</Text><Text style={[s.body, textStyle]}>{key === 'customerId' ? labelFor('customers', value) : key === 'vehicleId' ? labelFor('vehicles', value) : key === 'jobId' ? labelFor('jobs', value) : key === 'assignedUserId' ? state.snapshot?.assignees.find(assignee => assignee.userId === value)?.displayName ?? t('none') : key === 'startsAt' || key === 'endsAt' ? when(value) : key === 'status' ? statusText(value, reviewDraft.entity) : String(value ?? '—')}</Text></View>)}{reviewDraft.dependencies.length ? <Text style={[s.help, textStyle]}>{t('dependencies')}</Text> : null}{reviewDraft.state !== 'applied' && !reviewDraft.accessBlocked ? <>{supportsAutomaticDraftSync(reviewDraft) && reviewDraft.state === 'local' && state.phase === 'offline' ? <Button id="queue-sync-draft" disabled={busy} onPress={() => run(async () => { await controller.queueAutomaticDraft(reviewDraft.id); setReviewId(null); })}>{t('queueAutomaticDraft')}</Button> : null}{reviewDraft.state !== 'conflict' ? <Button id="send-draft" disabled={busy || state.phase !== 'online'} onPress={() => run(async () => { const result = await controller.sendDraft(reviewDraft.id); if (result) setReviewId(null); })}>{['uncertain', 'sending'].includes(reviewDraft.state) ? t('retry') : t('send')}</Button> : null}{['local', 'ready', 'rejected', 'conflict'].includes(reviewDraft.state) ? <Button id="edit-draft" secondary disabled={busy || reviewDraft.state === 'conflict' && state.phase !== 'online'} onPress={() => editDraft(reviewDraft)}>{reviewDraft.state === 'conflict' ? t('review') : t('edit')}</Button> : null}</> : null}{['local', 'ready', 'rejected', 'conflict'].includes(reviewDraft.state) ? <Button id="discard-draft" danger disabled={busy} onPress={() => confirmDiscard(reviewDraft)}>{t('discard')}</Button> : null}{state.phase !== 'online' ? <Text style={[s.help, textStyle]}>{t('reconnect_before_send')}</Text> : null}{notice}</View></Sheet> : null}</SafeAreaView>;
}
