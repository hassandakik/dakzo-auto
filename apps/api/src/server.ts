import { createServer } from 'node:http';
import { OBD_PROFILE_VERSION, OBD_PROTOCOLS, SimulationAdapter } from '@dakzo/core';
import type { Database } from '@dakzo/database';
import { AccountService } from './accounts.ts';
import type { AuthenticatedSession, Registration } from './accounts.ts';
import { ApiError, invalidInput } from './errors.ts';
import { validatePassword } from './passwords.ts';
import { AuthRateLimiter } from './rate-limit.ts';
import type { RateLimitOptions } from './rate-limit.ts';
import { expiredSessionCookie, hasSessionCookie, normalizeAllowedOrigins, readSessionCredential, sessionCookie, validateCsrf, validateOrigin } from './security.ts';
import type { SessionCredential } from './security.ts';
import { allowFields, emailField, invitationField, localeField, readJson, roleField, textField, uuidField } from './validation.ts';
import { WorkshopService } from './workshop.ts';
import { workshopRoute } from './workshop-routes.ts';
import { DiagnosticsService } from './diagnostics.ts';
import { diagnosticRoute } from './diagnostic-routes.ts';

export type ApiOptions = {
  database?: Database;
  registrationEnabled?: boolean;
  allowedOrigins?: readonly string[];
  secureCookies?: boolean;
  now?: () => Date;
  rateLimit?: RateLimitOptions;
  onUnexpectedError?: (error: unknown) => void;
  /** Isolated test servers only. Production defaults to rejecting fixture evidence. */
  allowDiagnosticFixtures?: boolean;
};

export function createApiServer(options: ApiOptions = {}) {
  const origins = normalizeAllowedOrigins(options.allowedOrigins ?? ['http://localhost:5173', 'http://127.0.0.1:5173'], options.secureCookies ?? false);
  const secureCookies = options.secureCookies ?? false;
  const service = options.database ? new AccountService(options.database, options) : null;
  const workshop = options.database ? new WorkshopService(options.database, options) : null;
  const diagnostics = options.database ? new DiagnosticsService(options.database, options) : null;
  const ready = options.database ? options.database.assertRuntimeRole().then(() => true, () => false) : Promise.resolve(false);
  const limiter = new AuthRateLimiter(options.rateLimit);

  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const path = request.url?.split('?')[0] ?? '/';
    const method = request.method ?? 'GET';
    const send = (status: number, data: unknown) => {
      response.statusCode = status;
      response.end(JSON.stringify(data));
    };
    const accountService = async () => {
      if (!service || !await ready) throw new ApiError(503, 'database_unavailable', 'Garage accounts need a configured database.');
      return service;
    };
    const requireSession = async (accounts: AccountService, mutation: boolean, credential: SessionCredential): Promise<AuthenticatedSession> => {
      const session = await accounts.session(credential.token, credential.transport);
      if (!session) throw new ApiError(401, 'authentication_required', 'Sign in to continue.');
      if (mutation) {
        validateCsrf(request, session.token);
        // A valid session-bound CSRF token also permits non-browser clients without Origin.
        // A supplied Origin must always match the configured application exactly.
        validateOrigin(request, origins, false);
      }
      return session;
    };
    const remoteAddress = request.socket.remoteAddress ?? 'unknown';

    try {
      if (method === 'GET' && path === '/health') {
        send(200, {
          service: 'dakzo-auto-api', version: '0.1.0', mode: 'development',
          realVehicleCommands: false, synchronizationImplemented: false,
          accountsConfigured: !!service,
          workshopConfigured: !!workshop,
          diagnosticStorageConfigured: !!diagnostics,
        });
        return;
      }
      if (method === 'GET' && path === '/api/v1/capabilities') {
        send(200, {
          source: 'development-catalog', supportedLocales: ['en', 'ar', 'fr'], currency: 'USD',
          vehicleYearTarget: { from: 2013, to: 2027 }, verifiedVehicleConfigurations: [],
          realVehicleCommands: false, available: ['simulated-diagnostics', 'native-read-only-standard-emissions-profile', ...(service ? ['native-mobile-accounts'] : []), ...(workshop ? ['persistent-garage-operations'] : []), ...(diagnostics ? ['diagnostic-evidence-storage'] : [])],
          accountsConfigured: !!service,
          diagnostics: { profile: OBD_PROFILE_VERSION, softwareImplemented: true, execution: 'native-device-only', adapter: 'OBDLink CX', protocols: OBD_PROTOCOLS, scope: 'standard-emissions', physicalQualification: 'pending', physicallyQualifiedConfigurations: [], serverVehicleWrites: false },
          planned: ['physical-vehicle-qualification', 'enhanced-manufacturer-diagnostics', 'verified-coding', 'garage-synchronization'],
        });
        return;
      }
      if (method === 'POST' && path === '/api/v1/demo/scan') {
        const adapter = new SimulationAdapter();
        try {
          await adapter.connect();
          send(200, await adapter.scan());
        } finally { await adapter.disconnect(); }
        return;
      }
      const nativeAuth = path.startsWith('/api/v1/mobile/auth/');
      const authAction = nativeAuth ? path.slice('/api/v1/mobile/auth/'.length) : path.startsWith('/api/v1/auth/') ? path.slice('/api/v1/auth/'.length) : null;
      if (!nativeAuth && !path.startsWith('/api/v1/auth/') && path !== '/api/v1/garages' && !path.startsWith('/api/v1/garages/')) {
        send(404, { error: { code: 'not_found', message: 'This API route is not available.' } });
        return;
      }

      const accounts = await accountService();
      const webSessionRoute = !nativeAuth && authAction !== null && ['session', 'register', 'login', 'logout'].includes(authAction);
      const credential = readSessionCredential(request, nativeAuth ? 'native' : webSessionRoute ? 'web' : undefined);
      // Native requests do not need an Origin, but a supplied one is always
      // checked, including reads. No cross-origin browser grant is added.
      if (credential.transport === 'native') validateOrigin(request, origins, false);
      if (method === 'GET' && authAction === 'session') {
        const session = await accounts.session(credential.token, credential.transport);
        if (!nativeAuth && !session && hasSessionCookie(request)) response.setHeader('Set-Cookie', expiredSessionCookie(secureCookies));
        send(200, await accounts.sessionPayload(session));
        return;
      }
      if (method === 'POST' && authAction === 'register') {
        validateOrigin(request, origins, !nativeAuth);
        const body = await readJson(request);
        allowFields(body, ['email', 'password', 'displayName', 'garageName', 'locale', 'invitation']);
        const email = emailField(body.email);
        limiter.consume(remoteAddress, email);
        validatePassword(body.password);
        const invitation = body.invitation === undefined ? undefined : invitationField(body.invitation);
        const input: Registration = {
          email, password: body.password, displayName: textField(body.displayName, 'Display name', 120),
          locale: localeField(body.locale), invitation,
          garageName: invitation ? undefined : textField(body.garageName, 'Garage name', 160),
        };
        const session = await accounts.register(input, nativeAuth ? 'native' : 'web');
        const payload = await accounts.sessionPayload(session);
        if (nativeAuth) send(201, { ...payload, accessToken: session.token, tokenType: 'Bearer' });
        else {
          response.setHeader('Set-Cookie', sessionCookie(session.token, secureCookies));
          send(201, payload);
        }
        return;
      }
      if (method === 'POST' && authAction === 'login') {
        validateOrigin(request, origins, !nativeAuth);
        const body = await readJson(request);
        allowFields(body, ['email', 'password']);
        const email = emailField(body.email);
        limiter.consume(remoteAddress, email);
        if (typeof body.password !== 'string' || !body.password.length || [...body.password].length > 128) throw invalidInput('Enter your email and password.');
        const session = await accounts.login(email, body.password, credential.token, nativeAuth ? 'native' : 'web');
        const payload = await accounts.sessionPayload(session);
        if (nativeAuth) send(200, { ...payload, accessToken: session.token, tokenType: 'Bearer' });
        else {
          response.setHeader('Set-Cookie', sessionCookie(session.token, secureCookies));
          send(200, payload);
        }
        return;
      }

      const session = await requireSession(accounts, method !== 'GET', credential);
      if (diagnostics && path.includes('/diagnostics')) {
        const handled = await diagnosticRoute(diagnostics, session.user.id, request);
        if (handled) { send(handled.status, handled.data); return; }
      }
      if (workshop && path.includes('/workshop')) {
        const handled = await workshopRoute(workshop, session.user.id, request);
        if (handled) { send(handled.status, handled.data); return; }
      }
      if (method === 'POST' && authAction === 'logout') {
        await accounts.logout(session);
        if (!nativeAuth) response.setHeader('Set-Cookie', expiredSessionCookie(secureCookies));
        send(200, { ok: true });
        return;
      }
      if (method === 'POST' && path === '/api/v1/auth/accept-invitation') {
        const body = await readJson(request);
        const invitation = invitationField(body);
        limiter.consume(remoteAddress, session.user.email);
        send(200, { garage: await accounts.acceptInvitation(session.user, invitation) });
        return;
      }
      if (path === '/api/v1/garages') {
        if (method === 'GET') {
          send(200, { garages: await accounts.listGarages(session.user.id) });
          return;
        }
        if (method === 'POST') {
          const body = await readJson(request);
          allowFields(body, ['name']);
          send(201, { garage: await accounts.createGarage(session.user.id, textField(body.name, 'Garage name', 160)) });
          return;
        }
      }
      const match = /^\/api\/v1\/garages\/([^/]+)(?:\/(members|invitations|audit)(?:\/([^/]+))?)?$/.exec(path);
      if (match) {
        const garageId = uuidField(match[1]);
        const collection = match[2];
        const record = match[3];
        if (!collection && method === 'GET') {
          send(200, { garage: await accounts.garage(session.user.id, garageId) });
          return;
        }
        if (!collection && method === 'PATCH') {
          const body = await readJson(request);
          allowFields(body, ['name']);
          send(200, { garage: await accounts.updateGarage(session.user.id, garageId, textField(body.name, 'Garage name', 160)) });
          return;
        }
        if (collection === 'members') {
          if (!record && method === 'GET') {
            send(200, { members: await accounts.members(session.user.id, garageId) });
            return;
          }
          if (record && method === 'PATCH') {
            const userId = uuidField(record);
            const body = await readJson(request);
            allowFields(body, ['role']);
            send(200, { member: await accounts.updateMember(session.user.id, garageId, userId, roleField(body.role)) });
            return;
          }
          if (record && method === 'DELETE') {
            await accounts.removeMember(session.user.id, garageId, uuidField(record));
            send(200, { ok: true });
            return;
          }
        }
        if (collection === 'invitations' && !record && method === 'POST') {
          const body = await readJson(request);
          allowFields(body, ['email', 'role']);
          send(201, await accounts.createInvitation(session.user.id, garageId, emailField(body.email), roleField(body.role)));
          return;
        }
        if (collection === 'audit' && !record && method === 'GET') {
          send(200, { events: await accounts.auditEvents(session.user.id, garageId) });
          return;
        }
      }
      send(404, { error: { code: 'not_found', message: 'This API route is not available.' } });
    } catch (error) {
      if (response.writableEnded || response.destroyed) return;
      if (error instanceof ApiError) {
        if (error.retryAfter !== undefined) response.setHeader('Retry-After', String(error.retryAfter));
        send(error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      options.onUnexpectedError?.(error);
      const connectionCodes = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '57P02', '57P03', '53300', '08006', '08001', '08003', '08004', '08007', '08P01'];
      const unavailable = !!error && typeof error === 'object' && 'code' in error && connectionCodes.includes(String(error.code));
      send(unavailable ? 503 : 500, { error: { code: unavailable ? 'database_unavailable' : 'unexpected_error', message: unavailable ? 'The account service is temporarily unavailable.' : 'The request could not be completed.' } });
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 100;
  return server;
}
