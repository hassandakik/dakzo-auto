import type { Database, DatabaseClient } from '@dakzo/database';
import { ApiError, notFound } from './errors.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { hasPermission, permissionsFor } from './permissions.ts';
import type { GarageRole, Permission } from './permissions.ts';
import { csrfForSession, invitationDurationMs, newToken, sessionDurationMs, tokenHash } from './security.ts';
import type { SessionTransport } from './security.ts';
import type { InvitationInput } from './validation.ts';

type UserRow = { id: string; email: string; display_name: string; locale: 'en' | 'ar' | 'fr'; password_hash?: string };
type GarageRow = { id: string; name: string; currency: 'USD'; role: GarageRole };
type MemberRow = { user_id: string; email: string; display_name: string; role: GarageRole; joined_at: Date };
type InvitationRow = { id: string; garage_id: string; email: string; role: GarageRole; created_by: string; expires_at: Date; accepted_at: Date | null };
export type AccountUser = { id: string; email: string; displayName: string; locale: 'en' | 'ar' | 'fr' };
export type GarageSummary = { id: string; name: string; currency: 'USD'; role: GarageRole; permissions: Permission[] };
export type AuthenticatedSession = { user: AccountUser; token: string; expiresAt: Date; transport: SessionTransport };
export type Registration = {
  email: string; password: string; displayName: string; locale: 'en' | 'ar' | 'fr';
  garageName?: string; invitation?: InvitationInput;
};

const userView = (user: UserRow): AccountUser => ({ id: user.id, email: user.email, displayName: user.display_name, locale: user.locale });
const garageView = (garage: GarageRow): GarageSummary => ({ ...garage, permissions: permissionsFor(garage.role) });
const memberView = (member: MemberRow) => ({ userId: member.user_id, email: member.email, displayName: member.display_name, role: member.role, joinedAt: member.joined_at.toISOString() });

export class AccountService {
  private database: Database;
  private now: () => Date;
  readonly registrationEnabled: boolean;

  constructor(database: Database, options: { registrationEnabled?: boolean; now?: () => Date } = {}) {
    this.database = database;
    this.now = options.now ?? (() => new Date());
    this.registrationEnabled = options.registrationEnabled ?? false;
  }

  async session(token: string | null, transport: SessionTransport = 'web'): Promise<AuthenticatedSession | null> {
    if (!token) return null;
    const result = await this.database.query<UserRow & { expires_at: Date }>(`
      SELECT u.id, u.email, u.display_name, u.locale, s.expires_at
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > $2 AND s.transport = $3
    `, [tokenHash(token), this.now(), transport]);
    const row = result.rows[0];
    return row ? { user: userView(row), token, expiresAt: row.expires_at, transport } : null;
  }

  async sessionPayload(session: AuthenticatedSession | null) {
    if (!session) return { user: null, garages: [], registrationEnabled: this.registrationEnabled };
    return {
      user: session.user, garages: await this.listGarages(session.user.id),
      csrfToken: csrfForSession(session.token), expiresAt: session.expiresAt.toISOString(),
      registrationEnabled: this.registrationEnabled,
    };
  }

  async register(input: Registration, transport: SessionTransport = 'web'): Promise<AuthenticatedSession> {
    if (!this.registrationEnabled && !input.invitation) throw new ApiError(403, 'registration_disabled', 'Account registration requires an invitation.');
    const passwordHash = await hashPassword(input.password);
    try {
      if (input.invitation) {
        return await this.database.withGarage(input.invitation.garageId, async client => {
          const invitation = await this.lockInvitation(client, input.invitation!, input.email);
          const user = await this.insertUser(client, input, passwordHash);
          await this.finishInvitation(client, invitation, user);
          return this.insertSession(client, user, transport);
        });
      }
      return await this.database.transaction(async client => {
        const user = await this.insertUser(client, input, passwordHash);
        const result = await client.query<{ id: string }>('INSERT INTO garages (name) VALUES ($1) RETURNING id', [input.garageName]);
        const garageId = result.rows[0]!.id;
        await client.query('INSERT INTO garage_memberships (garage_id, user_id, role) VALUES ($1, $2, $3)', [garageId, user.id, 'owner']);
        await client.query("SELECT set_config('dakzo.garage_id', $1, true)", [garageId]);
        await this.audit(client, garageId, user.id, 'garage.created', 'garage', garageId, { initialOwner: true });
        return this.insertSession(client, user, transport);
      });
    } catch (error) {
      if (this.isDatabaseError(error, '23505', 'users_email_key')) throw new ApiError(409, 'email_in_use', 'An account with this email already exists. Sign in to continue.');
      throw error;
    }
  }

  async login(email: string, password: string, previousToken: string | null, transport: SessionTransport = 'web'): Promise<AuthenticatedSession> {
    const result = await this.database.query<UserRow>('SELECT id, email, display_name, locale, password_hash FROM users WHERE email = $1', [email]);
    const row = result.rows[0];
    const matches = await verifyPassword(password, row?.password_hash);
    if (!row || !matches) throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
    return this.database.transaction(async client => {
      if (previousToken) await client.query('DELETE FROM sessions WHERE token_hash = $1 AND transport = $2', [tokenHash(previousToken), transport]);
      return this.insertSession(client, userView(row), transport);
    });
  }

  async logout(session: AuthenticatedSession): Promise<void> {
    await this.database.query('DELETE FROM sessions WHERE token_hash = $1 AND transport = $2', [tokenHash(session.token), session.transport]);
  }

  async listGarages(userId: string): Promise<GarageSummary[]> {
    const result = await this.database.query<GarageRow>(`
      SELECT g.id, g.name, g.currency, m.role
      FROM garages g JOIN garage_memberships m ON m.garage_id = g.id
      WHERE m.user_id = $1 ORDER BY g.name, g.id
    `, [userId]);
    return result.rows.map(garageView);
  }

  async createGarage(userId: string, name: string): Promise<GarageSummary> {
    return this.database.transaction(async client => {
      const result = await client.query<{ id: string }>('INSERT INTO garages (name) VALUES ($1) RETURNING id', [name]);
      const id = result.rows[0]!.id;
      await client.query('INSERT INTO garage_memberships (garage_id, user_id, role) VALUES ($1, $2, $3)', [id, userId, 'owner']);
      await client.query("SELECT set_config('dakzo.garage_id', $1, true)", [id]);
      await this.audit(client, id, userId, 'garage.created', 'garage', id, { initialOwner: true });
      return garageView({ id, name, currency: 'USD', role: 'owner' });
    });
  }

  async garage(userId: string, garageId: string): Promise<GarageSummary> {
    return this.database.withGarage(garageId, async client => garageView(await this.authorize(client, userId, garageId, 'garage:read')));
  }

  async updateGarage(userId: string, garageId: string, name: string): Promise<GarageSummary> {
    return this.database.withGarage(garageId, async client => {
      await this.lockGarage(client, garageId);
      const garage = await this.authorize(client, userId, garageId, 'garage:manage');
      await client.query('UPDATE garages SET name = $1, updated_at = $2 WHERE id = $3', [name, this.now(), garageId]);
      await this.audit(client, garageId, userId, 'garage.updated', 'garage', garageId, { fields: ['name'] });
      return garageView({ ...garage, name });
    });
  }

  async members(userId: string, garageId: string) {
    return this.database.withGarage(garageId, async client => {
      await this.authorize(client, userId, garageId, 'team:manage');
      const result = await client.query<MemberRow>(`
        SELECT m.user_id, u.email, u.display_name, m.role, m.joined_at
        FROM garage_memberships m JOIN users u ON u.id = m.user_id
        WHERE m.garage_id = $1 ORDER BY m.joined_at, m.user_id
      `, [garageId]);
      return result.rows.map(memberView);
    });
  }

  async updateMember(actorId: string, garageId: string, userId: string, role: GarageRole) {
    return this.database.withGarage(garageId, async client => {
      await this.lockGarage(client, garageId);
      await this.authorize(client, actorId, garageId, 'team:manage');
      const member = await this.getMember(client, garageId, userId);
      await this.protectFinalOwner(client, garageId, member.role, role);
      await client.query('UPDATE garage_memberships SET role = $1 WHERE garage_id = $2 AND user_id = $3', [role, garageId, userId]);
      if (member.role === 'owner' && role !== 'owner') await client.query('DELETE FROM garage_invitations WHERE garage_id = $1 AND created_by = $2 AND accepted_at IS NULL', [garageId, userId]);
      await this.audit(client, garageId, actorId, 'member.role_changed', 'user', userId, { previousRole: member.role, role });
      return memberView({ ...member, role });
    });
  }

  async removeMember(actorId: string, garageId: string, userId: string): Promise<void> {
    await this.database.withGarage(garageId, async client => {
      await this.lockGarage(client, garageId);
      await this.authorize(client, actorId, garageId, 'team:manage');
      const member = await this.getMember(client, garageId, userId);
      await this.protectFinalOwner(client, garageId, member.role, null);
      await client.query('DELETE FROM garage_memberships WHERE garage_id = $1 AND user_id = $2', [garageId, userId]);
      await client.query('DELETE FROM garage_invitations WHERE garage_id = $1 AND accepted_at IS NULL AND (email = $2 OR created_by = $3)', [garageId, member.email, userId]);
      await this.audit(client, garageId, actorId, 'member.removed', 'user', userId, { previousRole: member.role });
    });
  }

  async createInvitation(actorId: string, garageId: string, email: string, role: GarageRole) {
    return this.database.withGarage(garageId, async client => {
      await this.lockGarage(client, garageId);
      await this.authorize(client, actorId, garageId, 'team:manage');
      const exists = await client.query('SELECT 1 FROM garage_memberships m JOIN users u ON u.id = m.user_id WHERE m.garage_id = $1 AND u.email = $2', [garageId, email]);
      if (exists.rowCount) throw new ApiError(409, 'member_exists', 'This account is already a member of the garage.');
      await client.query('DELETE FROM garage_invitations WHERE garage_id = $1 AND email = $2 AND accepted_at IS NULL', [garageId, email]);
      const token = newToken();
      const expiresAt = new Date(this.now().getTime() + invitationDurationMs);
      const result = await client.query<{ id: string }>(`
        INSERT INTO garage_invitations (garage_id, email, role, token_hash, created_by, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id
      `, [garageId, email, role, tokenHash(token), actorId, expiresAt]);
      const id = result.rows[0]!.id;
      await this.audit(client, garageId, actorId, 'invitation.created', 'invitation', id, { role });
      return { invitation: { id, garageId, email, role, expiresAt: expiresAt.toISOString() }, token };
    });
  }

  async acceptInvitation(user: AccountUser, input: InvitationInput): Promise<GarageSummary> {
    return this.database.withGarage(input.garageId, async client => {
      const invitation = await this.lockInvitation(client, input, user.email);
      await this.finishInvitation(client, invitation, user);
      return garageView(await this.authorize(client, user.id, input.garageId, 'garage:read'));
    });
  }

  async auditEvents(userId: string, garageId: string) {
    return this.database.withGarage(garageId, async client => {
      await this.authorize(client, userId, garageId, 'team:manage');
      const result = await client.query<{ id: string; actor_user_id: string | null; action: string; entity_type: string; entity_id: string | null; details: Record<string, unknown>; created_at: Date }>(`
        SELECT id, actor_user_id, action, entity_type, entity_id, details, created_at
        FROM audit_events WHERE garage_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50
      `, [garageId]);
      return result.rows.map(row => ({ id: row.id, actorUserId: row.actor_user_id, action: row.action, entityType: row.entity_type, entityId: row.entity_id, details: row.details, createdAt: row.created_at.toISOString() }));
    });
  }

  private async insertUser(client: DatabaseClient, input: Registration, passwordHash: string): Promise<AccountUser> {
    const result = await client.query<UserRow>(`
      INSERT INTO users (email, display_name, password_hash, locale)
      VALUES ($1, $2, $3, $4) RETURNING id, email, display_name, locale
    `, [input.email, input.displayName, passwordHash, input.locale]);
    return userView(result.rows[0]!);
  }

  private async insertSession(client: DatabaseClient, user: AccountUser, transport: SessionTransport): Promise<AuthenticatedSession> {
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    await client.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= $2', [user.id, this.now()]);
    await client.query('DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE user_id = $1 ORDER BY created_at DESC, id DESC OFFSET 9)', [user.id]);
    const token = newToken();
    const expiresAt = new Date(this.now().getTime() + sessionDurationMs);
    await client.query('INSERT INTO sessions (user_id, token_hash, expires_at, transport) VALUES ($1, $2, $3, $4)', [user.id, tokenHash(token), expiresAt, transport]);
    return { user, token, expiresAt, transport };
  }

  private async authorize(client: DatabaseClient, userId: string, garageId: string, permission: Permission): Promise<GarageRow> {
    const result = await client.query<GarageRow>(`
      SELECT g.id, g.name, g.currency, m.role FROM garages g
      JOIN garage_memberships m ON m.garage_id = g.id
      WHERE g.id = $1 AND m.user_id = $2
    `, [garageId, userId]);
    const garage = result.rows[0];
    if (!garage) throw notFound();
    if (!hasPermission(garage.role, permission)) throw new ApiError(403, 'permission_denied', 'Your garage role does not allow this action.');
    return garage;
  }

  private async lockGarage(client: DatabaseClient, garageId: string): Promise<void> {
    const result = await client.query('SELECT id FROM garages WHERE id = $1 FOR UPDATE', [garageId]);
    if (!result.rowCount) throw notFound();
  }

  private async getMember(client: DatabaseClient, garageId: string, userId: string): Promise<MemberRow> {
    const result = await client.query<MemberRow>(`
      SELECT m.user_id, u.email, u.display_name, m.role, m.joined_at
      FROM garage_memberships m JOIN users u ON u.id = m.user_id
      WHERE m.garage_id = $1 AND m.user_id = $2
    `, [garageId, userId]);
    if (!result.rows[0]) throw notFound();
    return result.rows[0];
  }

  private async protectFinalOwner(client: DatabaseClient, garageId: string, previous: GarageRole, next: GarageRole | null): Promise<void> {
    if (previous !== 'owner' || next === 'owner') return;
    const result = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM garage_memberships WHERE garage_id = $1 AND role = 'owner'", [garageId]);
    if (result.rows[0]!.count <= 1) throw new ApiError(409, 'last_owner', 'Keep at least one owner in this garage.');
  }

  private async lockInvitation(client: DatabaseClient, input: InvitationInput, email: string): Promise<InvitationRow> {
    try { await this.lockGarage(client, input.garageId); }
    catch (error) {
      if (error instanceof ApiError && error.code === 'not_found') throw new ApiError(400, 'invalid_invitation', 'The invitation details are invalid.');
      throw error;
    }
    const result = await client.query<InvitationRow>('SELECT id, garage_id, email, role, created_by, expires_at, accepted_at FROM garage_invitations WHERE garage_id = $1 AND token_hash = $2 FOR UPDATE', [input.garageId, tokenHash(input.token)]);
    const invitation = result.rows[0];
    if (!invitation) throw new ApiError(400, 'invalid_invitation', 'The invitation details are invalid.');
    if (invitation.accepted_at) throw new ApiError(409, 'invitation_used', 'This invitation has already been accepted.');
    if (invitation.expires_at.getTime() <= this.now().getTime()) throw new ApiError(410, 'invitation_expired', 'This invitation has expired. Ask an owner for a new one.');
    if (invitation.email !== email) throw new ApiError(403, 'invitation_email_mismatch', 'Sign in with the email address named on the invitation.');
    const creator = await client.query("SELECT 1 FROM garage_memberships WHERE garage_id = $1 AND user_id = $2 AND role = 'owner'", [input.garageId, invitation.created_by]);
    if (!creator.rowCount) throw new ApiError(400, 'invalid_invitation', 'The invitation is no longer valid. Ask an owner for a new one.');
    return invitation;
  }

  private async finishInvitation(client: DatabaseClient, invitation: InvitationRow, user: AccountUser): Promise<void> {
    await client.query('INSERT INTO garage_memberships (garage_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (garage_id, user_id) DO NOTHING', [invitation.garage_id, user.id, invitation.role]);
    await client.query('UPDATE garage_invitations SET accepted_at = $1, accepted_by = $2 WHERE id = $3 AND garage_id = $4', [this.now(), user.id, invitation.id, invitation.garage_id]);
    await client.query('DELETE FROM garage_invitations WHERE garage_id = $1 AND email = $2 AND accepted_at IS NULL', [invitation.garage_id, invitation.email]);
    await this.audit(client, invitation.garage_id, user.id, 'invitation.accepted', 'invitation', invitation.id, {});
  }

  private async audit(client: DatabaseClient, garageId: string, actorId: string, action: string, entityType: string, entityId: string, details: Record<string, unknown>): Promise<void> {
    await client.query('INSERT INTO audit_events (garage_id, actor_user_id, action, entity_type, entity_id, details) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [garageId, actorId, action, entityType, entityId, JSON.stringify(details)]);
  }

  private isDatabaseError(error: unknown, code: string, constraint: string): boolean {
    return !!error && typeof error === 'object' && 'code' in error && error.code === code && 'constraint' in error && error.constraint === constraint;
  }
}
