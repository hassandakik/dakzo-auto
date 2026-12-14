import { Database } from '@dakzo/database';
import { createApiServer } from './server.ts';
import { normalizeAllowedOrigins } from './security.ts';

const host = process.env.API_HOST ?? '127.0.0.1';
const port = Number(process.env.API_PORT ?? 4100);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('API_PORT must be a valid TCP port.');
const production = process.env.NODE_ENV === 'production';
if (production && !process.env.APP_ORIGIN) throw new Error('Production requires an explicit HTTPS APP_ORIGIN.');
const allowedOrigins = [...normalizeAllowedOrigins(process.env.APP_ORIGIN ? [process.env.APP_ORIGIN] : ['http://localhost:5173', 'http://127.0.0.1:5173'], production)];
const database = process.env.DATABASE_URL ? new Database({
  connectionString: process.env.DATABASE_URL,
  onIdleError: error => process.stderr.write(`Account database connection interrupted (${error.name}).\n`),
}) : undefined;
if (database) {
  try { await database.assertRuntimeRole(); }
  catch {
    await database.close();
    throw new Error('The account database is unavailable or its runtime permissions are not ready. Run the documented database setup and use the restricted application role.');
  }
}
const server = createApiServer({
  database, allowedOrigins, secureCookies: production,
  registrationEnabled: process.env.ALLOW_ACCOUNT_REGISTRATION === 'true',
  onUnexpectedError: error => process.stderr.write(`Account API request failed (${error instanceof Error ? error.name : 'Error'}).\n`),
});
server.listen(port, host, () => process.stdout.write(`DAKZO development API running at http://${host}:${port}\n`));
let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close(() => { void (database?.close() ?? Promise.resolve()).finally(() => process.exit(0)); });
  setTimeout(() => process.exit(1), 10000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
