import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const adminPassword = randomBytes(24).toString('hex');
const runtimePassword = randomBytes(24).toString('hex');
const path = fileURLToPath(new URL('../.env', import.meta.url));
const content = `# Generated local development configuration. Keep this file out of source control.
API_HOST=127.0.0.1
API_PORT=4100
APP_ORIGIN=http://127.0.0.1:5173
ALLOW_ACCOUNT_REGISTRATION=true
DATABASE_ADMIN_PASSWORD=${adminPassword}
DATABASE_RUNTIME_PASSWORD=${runtimePassword}
DATABASE_RUNTIME_ROLE=dakzo_app
MIGRATION_DATABASE_URL=postgresql://dakzo_admin:${adminPassword}@127.0.0.1:5432/dakzo_auto
DATABASE_URL=postgresql://dakzo_app:${runtimePassword}@127.0.0.1:5432/dakzo_auto
`;
try {
  await writeFile(path, content, { flag: 'wx', mode: 0o600 });
  console.log('Created local .env with separate generated database credentials.');
  console.log('Next: docker compose up -d --wait, then npm run db:prepare.');
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
    console.log('An .env file already exists and was preserved. Review .env.example for any new settings.');
  } else throw error;
}
