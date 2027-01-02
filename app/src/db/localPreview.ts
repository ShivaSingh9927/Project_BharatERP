import { closePools, ownerPool } from './pool.ts';

const mode = process.argv[2] ?? 'validate';

function localDatabase(name: string): URL {
  const raw = process.env[name];
  if (!raw) throw new Error(name + ' is missing. Copy app/.env.example to app/.env.');
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/bharaterp' || url.search) {
    throw new Error(name + ' must point to the local bharaterp development database. Remote or customized targets are not changed by this launcher.');
  }
  return url;
}

try {
  const owner = localDatabase('DATABASE_URL');
  const app = localDatabase('APP_DATABASE_URL');
  if (owner.hostname !== app.hostname || (owner.port || '5432') !== (app.port || '5432') ||
      owner.username === app.username || app.username !== 'bharaterp_app') {
    throw new Error('Database URLs must target the same local database with separate owner and bharaterp_app runtime users.');
  }
  if (mode === 'validate') {
    console.log('Local database configuration validated. Existing data will not be reset.');
    await closePools();
  } else if (mode === 'seed-if-empty') {
    // Query only the schema owner, before launching the local review server.
    // Existing tenants are left untouched; the demo seed is not idempotent.
    const result = await ownerPool.query<{n:string}>('SELECT count(*)::text AS n FROM clients');
    if (result.rows[0]?.n !== '0') {
      console.log('Existing clients found; skipping demo data.');
      await closePools();
    } else {
      console.log('Empty database: creating synthetic ERP demo data.');
      await import('../seed/demo.ts');
    }
  } else {
    throw new Error('Unknown local preview command');
  }
} catch (error) {
  // Do not print connection URLs or credentials.
  console.error('Local startup stopped. ' + (error instanceof Error ? error.message : 'Unknown error'));
  await closePools().catch(() => {});
  process.exitCode = 1;
}
