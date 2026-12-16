import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Locale } from '@dakzo/core';
import { AccountApi, AccountApiError, garageRoles } from './account-client';
import type { AccountSession, GarageInvitation, GarageMember, GarageRole } from './account-client';
import { accountErrorKey, accountText } from './account-i18n';
import type { AccountTextKey } from './account-i18n';
import SupportSummary from './SupportSummary';
import './accounts.css';

type Text = (key: AccountTextKey, values?: Record<string, string>) => string;
type Notice = { key: AccountTextKey; error?: boolean };
type MemberSnapshot = { garageId: string; status: 'loading' | 'ready' | 'error'; data: GarageMember[] };
type SharedInvitation = GarageInvitation & { garageId: string };
type AuthMode = 'login' | 'register' | 'join';
const descriptions: Record<GarageRole, AccountTextKey> = { owner: 'ownerDescription', manager: 'managerDescription', technician: 'technicianDescription', viewer: 'viewerDescription' };
const connectionErrors = new Set(['network_error', 'request_timeout', 'service_unavailable', 'database_unavailable', 'database_not_configured', 'invalid_response']);
const isAborted = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

function MemberCard({ member, currentUserId, owners, busy, locale, t, onRole, onRemove }: {
  member: GarageMember; currentUserId: string; owners: number; busy: boolean; locale: Locale; t: Text;
  onRole: (userId: string, role: GarageRole) => Promise<boolean>;
  onRemove: (userId: string) => Promise<boolean>;
}) {
  const [desiredRole, setDesiredRole] = useState(member.role);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  useEffect(() => { setDesiredRole(member.role); setConfirmRemoval(false); }, [member.role]);
  const protectedOwner = member.role === 'owner' && owners <= 1;
  return <article className="account-member">
    <div className="account-member-identity">
      <div className="account-initial" aria-hidden="true">{Array.from(member.displayName)[0]?.toLocaleUpperCase(locale)}</div>
      <div><strong dir="auto">{member.displayName}{member.userId === currentUserId && <span className="account-you">{t('you')}</span>}</strong><span className="account-email" dir="ltr">{member.email}</span><small>{t('joined')} · {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(member.joinedAt))}</small></div>
    </div>
    <div className="account-member-actions">
      <form onSubmit={event => { event.preventDefault(); void onRole(member.userId, desiredRole); }}>
        <select value={desiredRole} onChange={event => setDesiredRole(event.currentTarget.value as GarageRole)} disabled={busy || protectedOwner} aria-label={`${t('roleFor')} ${member.displayName}`}>
          {garageRoles.map(value => <option key={value} value={value}>{t(value)}</option>)}
        </select>
        <button className="button secondary small" disabled={busy || protectedOwner || desiredRole === member.role} type="submit">{t('saveRole')}</button>
      </form>
      <button className="account-remove" type="button" disabled={busy || protectedOwner} onClick={() => setConfirmRemoval(value => !value)}>{t('removeAccess')}</button>
    </div>
    {protectedOwner && <p className="account-owner-note">{t('ownerProtected')}</p>}
    {confirmRemoval && !protectedOwner && <div className="account-removal" role="group" aria-label={t('removeTitle')}>
      <strong>{t('removeTitle')}</strong><p>{t('removeBody', { name: member.displayName })}</p>
      <div className="account-actions"><button className="button secondary small" type="button" disabled={busy} onClick={() => setConfirmRemoval(false)}>{t('cancel')}</button><button className="button account-danger small" type="button" disabled={busy} onClick={() => { void onRemove(member.userId).then(removed => { if (removed) setConfirmRemoval(false); }); }}>{t('confirmRemove')}</button></div>
    </div>}
  </article>;
}

export default function AccountPage({ locale, api: providedApi, onSessionChange, onOpenWorkshop }: { locale: Locale; api?: AccountApi; onSessionChange?: (session: AccountSession) => void; onOpenWorkshop?: (garageId?: string) => void }) {
  const [api] = useState(() => providedApi ?? new AccountApi());
  const sessionCallback = useRef(onSessionChange);
  sessionCallback.current = onSessionChange;
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [session, setSession] = useState<AccountSession | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [mode, setMode] = useState<AuthMode>('login');
  const [busy, setBusy] = useState<string | null>(null);
  const actionInFlight = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [members, setMembers] = useState<MemberSnapshot | null>(null);
  const [teamVersion, setTeamVersion] = useState(0);
  const [invitation, setInvitation] = useState<SharedInvitation | null>(null);
  const [invitedRole, setInvitedRole] = useState<GarageRole>('technician');
  const t: Text = (key, values = {}) => accountText(locale, key, values);
  const garage = session?.garages.find(item => item.id === selectedId) ?? session?.garages[0];
  const activeInvitation = invitation?.garageId === garage?.id ? invitation : null;
  const team = members?.garageId === garage?.id ? members : null;

  const receiveSession = (next: AccountSession, preferredGarage?: string) => {
    setSession(next);
    sessionCallback.current?.(next);
    setStatus('ready');
    setSelectedId(current => next.garages.some(item => item.id === preferredGarage) ? preferredGarage! : next.garages.some(item => item.id === current) ? current : next.garages[0]?.id ?? '');
    if (!next.user) { setInvitation(null); setMembers(null); }
    if (!next.registrationEnabled) setMode(current => current === 'register' ? 'login' : current);
  };
  const failure = (error: unknown, changeSaved = false) => {
    if (isAborted(error)) return;
    const code = error instanceof AccountApiError ? error.code : 'request_failed';
    setNotice({ key: changeSaved ? 'savedRefreshFailed' : accountErrorKey(code), error: true });
    if (changeSaved || connectionErrors.has(code)) setStatus('unavailable');
    if (error instanceof AccountApiError && error.status === 401) {
      const signedOut: AccountSession = { user: null, garages: [], registrationEnabled: session?.registrationEnabled ?? false };
      setSession(signedOut);
      sessionCallback.current?.(signedOut);
      setInvitation(null);
      setMembers(null);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void api.session(controller.signal).then(next => {
      if (!controller.signal.aborted) receiveSession(next);
    }).catch(error => {
      if (!controller.signal.aborted && !isAborted(error)) { failure(error); setStatus('unavailable'); }
    });
    return () => controller.abort();
  }, [api]);

  useEffect(() => {
    if (status !== 'ready' || !session?.user || !garage || garage.role !== 'owner') { setMembers(null); return; }
    const garageId = garage.id;
    const controller = new AbortController();
    setMembers({ garageId, status: 'loading', data: [] });
    void api.members(garageId, controller.signal).then(data => {
      if (!controller.signal.aborted) setMembers({ garageId, status: 'ready', data });
    }).catch(error => {
      if (controller.signal.aborted || isAborted(error)) return;
      setMembers({ garageId, status: 'error', data: [] });
      if (error instanceof AccountApiError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        failure(error);
        void api.session(controller.signal).then(next => { if (!controller.signal.aborted) receiveSession(next); }).catch(() => {});
      }
    });
    return () => controller.abort();
  }, [api, garage?.id, garage?.role, session?.user?.id, status, teamVersion]);

  const refresh = async () => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy('refresh');
    try {
      receiveSession(await api.session());
      setTeamVersion(value => value + 1);
      setNotice({ key: 'accountRefreshed' });
    } catch (error) { if (!isAborted(error)) { failure(error); setStatus('unavailable'); } }
    finally { actionInFlight.current = false; setBusy(null); }
  };

  const perform = async (action: string, work: () => Promise<unknown>, success: AccountTextKey, options: { refresh?: boolean; selectNew?: boolean; preferredGarage?: string } = {}): Promise<boolean> => {
    if (actionInFlight.current) return false;
    actionInFlight.current = true;
    setBusy(action);
    setNotice(null);
    let changeSaved = false;
    const previousIds = new Set(session?.garages.map(item => item.id));
    try {
      await work();
      changeSaved = true;
      if (options.refresh !== false) {
        const next = await api.session();
        const preferred = options.selectNew ? next.garages.find(item => !previousIds.has(item.id))?.id : options.preferredGarage;
        receiveSession(next, preferred);
        setTeamVersion(value => value + 1);
      }
      setNotice({ key: success });
      return true;
    } catch (error) { failure(error, changeSaved); return false; }
    finally { actionInFlight.current = false; setBusy(null); }
  };

  const authenticate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (actionInFlight.current) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const email = String(values.get('email') ?? '').trim();
    const password = String(values.get('password') ?? '');
    if (mode !== 'login' && (Array.from(password).length < 15 || Array.from(password).length > 128)) { setNotice({ key: 'errorPassword', error: true }); return; }
    actionInFlight.current = true;
    setBusy('authenticate');
    setNotice(null);
    try {
      const next = mode === 'login' ? await api.login(email, password) : await api.register({
        email, password, displayName: String(values.get('displayName') ?? '').trim(), locale,
        ...(mode === 'register' ? { garageName: String(values.get('garageName') ?? '').trim() } : { invitation: { garageId: String(values.get('garageId') ?? '').trim(), token: String(values.get('invitationToken') ?? '').trim() } }),
      });
      form.reset();
      receiveSession(next);
      setTeamVersion(value => value + 1);
      setNotice({ key: mode === 'login' ? 'welcome' : mode === 'join' ? 'invitationAccepted' : 'accountCreated' });
    } catch (error) { failure(error); }
    finally { actionInFlight.current = false; setBusy(null); }
  };

  const shareText = activeInvitation ? [
    'DAKZO Auto',
    `${t('invitationGarage')}: ${activeInvitation.garageId}`,
    `${t('invitationEmail')}: ${activeInvitation.invitation.email}`,
    `${t('invitationToken')}: ${activeInvitation.token}`,
  ].join('\n') : '';

  const notification = notice && <div className={`account-notice ${notice.error ? 'is-error' : ''}`} role={notice.error ? 'alert' : 'status'}>{t(notice.key)}</div>;
  const scope = <div className="account-scope"><span className="account-scope-icon" aria-hidden="true">D</span><div><strong>{t('scopeTitle')}</strong><p>{t('scopeBody')}</p></div></div>;

  if (status === 'loading') return <section className="panel account-loading" aria-live="polite"><span className="account-loader" aria-hidden="true"/><p>{t('loading')}</p></section>;
  if (status === 'unavailable') return <div className="account-page">{notification}<section className="panel account-unavailable"><span className="account-emblem" aria-hidden="true">D</span><h2>{t('unavailableTitle')}</h2><p>{t('unavailableBody')}</p><button className="button primary" onClick={() => void refresh()} disabled={busy !== null}>{busy === 'refresh' ? t('processing') : t('retry')}</button></section></div>;

  if (!session?.user) return <div className="account-page">{notification}<div className="account-auth-layout">
    <section className="account-welcome"><span className="eyebrow">DAKZO AUTO</span><h2>{t('authTitle')}</h2><p>{t('authBody')}</p><div className="account-access-preview">{(['owner', 'manager', 'technician', 'viewer'] as GarageRole[]).map(value => <div key={value}><span className="account-access-dot"/><div><strong>{t(value)}</strong><small>{t(descriptions[value])}</small></div></div>)}</div></section>
    <section className="panel account-auth-panel"><div className="account-auth-tabs" aria-label={t('signIn')}>
      <button type="button" disabled={busy !== null} aria-pressed={mode === 'login'} className={mode === 'login' ? 'selected' : ''} onClick={() => { setMode('login'); setNotice(null); }}>{t('signIn')}</button>
      {session?.registrationEnabled && <button type="button" disabled={busy !== null} aria-pressed={mode === 'register'} className={mode === 'register' ? 'selected' : ''} onClick={() => { setMode('register'); setNotice(null); }}>{t('createAccount')}</button>}
      <button type="button" disabled={busy !== null} aria-pressed={mode === 'join'} className={mode === 'join' ? 'selected' : ''} onClick={() => { setMode('join'); setNotice(null); }}>{t('joinWithInvitation')}</button>
    </div><form key={mode} className="account-form" onSubmit={event => void authenticate(event)}>
      <fieldset disabled={busy !== null}>
        {mode !== 'login' && <label>{t('displayName')}<input name="displayName" autoComplete="name" required maxLength={120}/></label>}
        <label>{t('email')}<input name="email" type="email" autoComplete="username" dir="ltr" required maxLength={254}/></label>
        <label>{t('password')}<input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required maxLength={256} dir="auto"/>{mode !== 'login' && <small>{t('passwordHelp')}</small>}</label>
        {mode === 'register' && <label>{t('garageName')}<input name="garageName" required maxLength={160} autoComplete="organization"/></label>}
        {mode === 'join' && <><p className="account-form-intro">{t('invitedRegistrationBody')}</p><label>{t('garageId')}<input name="garageId" required maxLength={36} autoComplete="off" spellCheck={false} dir="ltr"/></label><label>{t('invitationToken')}<input name="invitationToken" type="password" required maxLength={256} autoComplete="off" spellCheck={false} dir="ltr"/></label></>}
        <button className="button primary full-width" type="submit">{busy === 'authenticate' ? t('processing') : t(mode === 'login' ? 'signIn' : mode === 'join' ? 'createAndJoin' : 'createAccount')}</button>
      </fieldset>
      {!session?.registrationEnabled && mode === 'login' && <p className="account-form-caption">{t('registrationClosed')}</p>}
    </form></section>
  </div>{scope}</div>;

  const user = session.user;
  return <div className="account-page" aria-busy={busy !== null}>
    {notification}
    <section className="panel account-profile"><div className="account-profile-identity"><div className="account-profile-avatar" aria-hidden="true">{Array.from(user.displayName)[0]?.toLocaleUpperCase(locale)}</div><div><small>{t('signedInAs')}</small><h2 dir="auto">{user.displayName}</h2><span className="account-email" dir="ltr">{user.email}</span></div></div><div className="account-profile-actions">{onOpenWorkshop && garage && <button className="button primary small" type="button" disabled={busy !== null} onClick={() => onOpenWorkshop(garage.id)}>{locale === 'ar' ? 'فتح الورشة' : locale === 'fr' ? 'Ouvrir le garage' : 'Open workshop'}</button>}<span className="badge ready">{t('connected')}</span><div className="account-actions"><button className="button secondary small" disabled={busy !== null} onClick={() => void refresh()}>{t('refresh')}</button><button className="button secondary small" disabled={busy !== null} onClick={() => { void perform('logout', () => api.logout(), 'loggedOut'); }}>{t('signOut')}</button></div></div></section>
    {scope}
    <SupportSummary key={user.id} locale={locale}/>
    <div className="account-workspace-heading"><label><span>{t('selectedGarage')}</span><select value={garage?.id ?? ''} disabled={busy !== null || !session.garages.length} onChange={event => { setSelectedId(event.currentTarget.value); setNotice(null); setInvitation(null); }} aria-label={t('selectedGarage')}>
      {!session.garages.length && <option value="">—</option>}{session.garages.map(item => <option key={item.id} value={item.id}>{item.name} · {t(item.role)}</option>)}
    </select></label>{garage && <span className="badge neutral">USD</span>}</div>
    {!garage && <section className="panel account-empty"><p>{t('noGarages')}</p></section>}
    {garage && <div className="account-garage-grid">
      <section className="panel account-card"><div className="account-card-heading"><span className="eyebrow muted">{t('garageSettings')}</span><h2 dir="auto">{garage.name}</h2></div>
        {garage.role === 'owner' ? <form key={`${garage.id}:${garage.name}`} className="account-form" onSubmit={event => {
          event.preventDefault(); const form = event.currentTarget; const name = String(new FormData(form).get('name') ?? '').trim();
          void perform('rename', () => api.renameGarage(garage.id, name), 'garageSaved');
        }}><fieldset disabled={busy !== null}><label>{t('garageName')}<input name="name" defaultValue={garage.name} maxLength={160} required/></label><button className="button secondary" type="submit">{busy === 'rename' ? t('processing') : t('saveGarage')}</button></fieldset></form> : <p className="account-card-caption">{t('ownerOnly')}</p>}
        <dl className="account-garage-meta"><div><dt>{t('currency')}</dt><dd>USD</dd></div><div><dt>{t('garageReference')}</dt><dd className="account-reference" dir="ltr">{garage.id}</dd></div></dl>
      </section>
      <section className="panel account-role-card"><span className="eyebrow muted">{t('currentRole')}</span><div className="account-role-emblem" aria-hidden="true">{garage.role === 'owner' ? '01' : garage.role === 'manager' ? '02' : garage.role === 'technician' ? '03' : '04'}</div><h2>{t(garage.role)}</h2><p>{t(descriptions[garage.role])}</p><span className="account-role-rule"/></section>
    </div>}
    {garage?.role === 'owner' && <section className="panel account-team"><header className="account-section-heading"><div><h2>{t('teamTitle')}</h2><p>{t('teamBody')}</p></div>{team?.status === 'ready' && <span className="count">{team.data.length}</span>}</header>
      {!team || team.status === 'loading' ? <p className="account-section-status" role="status">{t('teamLoading')}</p> : team.status === 'error' ? <div className="account-section-status"><p>{t('teamUnavailable')}</p><button className="button secondary small" disabled={busy !== null} onClick={() => setTeamVersion(value => value + 1)}>{t('retry')}</button></div> : <div className="account-members">{team.data.map(member => <MemberCard key={member.userId} member={member} currentUserId={user.id} owners={team.data.filter(item => item.role === 'owner').length} busy={busy !== null} locale={locale} t={t}
        onRole={(userId, nextRole) => perform('role', () => api.changeRole(garage.id, userId, nextRole), 'roleSaved')}
        onRemove={userId => perform('remove', () => api.removeMember(garage.id, userId), 'memberRemoved')}/>)}</div>}
    </section>}
    {garage?.role === 'owner' && <section className="panel account-card account-invite-card"><header className="account-section-heading"><div><h2>{t('inviteTitle')}</h2><p>{t('inviteBody')}</p></div></header><form className="account-form" onSubmit={event => {
      event.preventDefault(); const form = event.currentTarget; const email = String(new FormData(form).get('email') ?? '').trim();
      void perform('invite', async () => { const created = await api.invite(garage.id, email, invitedRole); setInvitation({ ...created, garageId: garage.id }); }, 'invitationReady', { refresh: false }).then(saved => { if (saved) { form.reset(); setInvitedRole('technician'); } });
    }}><fieldset disabled={busy !== null}><div className="account-form-grid"><label>{t('inviteEmail')}<input name="email" type="email" required maxLength={254} autoComplete="off" dir="ltr"/></label><label>{t('inviteRole')}<select value={invitedRole} onChange={event => setInvitedRole(event.currentTarget.value as GarageRole)}>{garageRoles.map(value => <option key={value} value={value}>{t(value)}</option>)}</select></label></div><p className="account-form-caption">{t(descriptions[invitedRole])}</p><button className="button primary" type="submit">{busy === 'invite' ? t('processing') : t('createInvitation')}</button></fieldset></form>
      {activeInvitation && <div className="account-invitation-result"><div><span className="badge ready">{t('invitationReady')}</span><p>{t('invitationOnce')}</p></div><label className="account-invitation-copy-label">{t('invitationDetails')}<textarea readOnly value={shareText} rows={5} dir="ltr" spellCheck={false} aria-label={t('invitationDetails')} onFocus={event => event.currentTarget.select()}/></label><div className="account-invitation-expiry"><span>{t('invitationExpires')}</span><strong>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(activeInvitation.invitation.expiresAt))}</strong></div><p className="account-form-caption">{t('invitationDelivery')}</p><div className="account-actions"><button className="button secondary" onClick={() => { void (async () => { try { if (!navigator.clipboard) throw new Error('Clipboard unavailable'); await navigator.clipboard.writeText(shareText); setNotice({ key: 'copied' }); } catch { setNotice({ key: 'clipboardUnavailable', error: true }); } })(); }}>{t('copyInvitation')}</button><button className="text-button" onClick={() => setInvitation(null)}>{t('hideInvitation')}</button></div></div>}
    </section>}
    <div className="account-bottom-grid">
      <section className="panel account-card"><header className="account-card-heading"><h2>{t('newGarage')}</h2><p>{t('newGarageBody')}</p></header><form className="account-form" onSubmit={event => {
        event.preventDefault(); const form = event.currentTarget; const name = String(new FormData(form).get('name') ?? '').trim();
        void perform('create-garage', () => api.createGarage(name), 'garageCreated', { selectNew: true }).then(saved => { if (saved) form.reset(); });
      }}><fieldset disabled={busy !== null}><label>{t('garageName')}<input name="name" maxLength={160} required/></label><button className="button secondary" type="submit">{busy === 'create-garage' ? t('processing') : t('createGarage')}</button></fieldset></form></section>
      <section className="panel account-card"><header className="account-card-heading"><h2>{t('acceptTitle')}</h2><p>{t('acceptBody')}</p></header><form className="account-form" onSubmit={event => {
        event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form); const garageId = String(fields.get('garageId') ?? '').trim(); const invitationToken = String(fields.get('token') ?? '').trim();
        void perform('accept-invite', () => api.acceptInvitation(garageId, invitationToken), 'invitationAccepted', { preferredGarage: garageId }).then(saved => { if (saved) form.reset(); });
      }}><fieldset disabled={busy !== null}><label>{t('garageId')}<input name="garageId" required maxLength={36} autoComplete="off" spellCheck={false} dir="ltr"/></label><label>{t('invitationToken')}<input name="token" type="password" required maxLength={256} autoComplete="off" spellCheck={false} dir="ltr"/></label><p className="account-form-caption">{t('acceptingAs', { email: user.email })}</p><button className="button secondary" type="submit">{busy === 'accept-invite' ? t('processing') : t('acceptInvitation')}</button></fieldset></form></section>
    </div>
  </div>;
}
