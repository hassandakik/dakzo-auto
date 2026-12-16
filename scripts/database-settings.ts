type SettingsInput = {
  migrationUrl?: string;
  runtimeUrl?: string;
  role?: string;
  password?: string;
};

const tlsParameters = new Set(['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslnegotiation']);

function parseDatabaseUrl(value: string): URL {
  try {
    const url = new URL(value);
    const port = Number(url.port || 5432);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password || url.pathname.length < 2 || url.hash || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    decodeURI(url.pathname);
    const seen = new Set<string>();
    for (const [key, entry] of url.searchParams) {
      // pg lets query parameters override connection identities. Only TLS
      // options are accepted by this setup helper; identity stays in the URL.
      if (!tlsParameters.has(key) || !entry || seen.has(key)) throw new Error();
      seen.add(key);
    }
    return url;
  } catch {
    // Native URL errors may include the original credential-bearing input.
    throw new Error('Use complete PostgreSQL URLs with encoded credentials, an explicit database and only supported TLS query options.');
  }
}

export function validateDatabaseSettings(input: SettingsInput) {
  const { migrationUrl, runtimeUrl, role, password } = input;
  if (!migrationUrl || !runtimeUrl || !role || !password) throw new Error('Set migration and runtime database settings first. For local development, run npm run configure:local.');
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role) || password.length < 24) throw new Error('Use a valid runtime role and a generated password of at least 24 characters.');
  const migrationTarget = parseDatabaseUrl(migrationUrl);
  const runtimeTarget = parseDatabaseUrl(runtimeUrl);
  if (migrationTarget.hostname.toLowerCase() !== runtimeTarget.hostname.toLowerCase() || (migrationTarget.port || '5432') !== (runtimeTarget.port || '5432') || decodeURI(migrationTarget.pathname) !== decodeURI(runtimeTarget.pathname) || decodeURIComponent(runtimeTarget.username) !== role) throw new Error('Migration and runtime URLs must identify the same database and the configured runtime role.');
  if (decodeURIComponent(migrationTarget.username) === role) throw new Error('Migration and runtime accounts must be separate.');
  if (decodeURIComponent(runtimeTarget.password) !== password) throw new Error('The runtime URL password must match DATABASE_RUNTIME_PASSWORD before database preparation.');
  return { migrationUrl: migrationTarget.href, runtimeUrl: runtimeTarget.href, role, password };
}
