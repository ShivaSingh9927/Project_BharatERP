import { createServer } from 'node:http';
import { renderWhatsApp, demoWhatsAppRows, configChecks } from './whatsapp.ts';
import { renderShell } from './views.ts';

// Standalone, synthetic data only. Does not import the ERP database or Meta API.
const port = Number(process.env.WHATSAPP_DEMO_PORT ?? 4321);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid WHATSAPP_DEMO_PORT');
const now = Date.now();
const rows = demoWhatsAppRows(now);
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1:' + port);
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Demo only: no messages are sent or saved.');
    return;
  }
  if (url.pathname === '/') { res.writeHead(302, { Location: '/whatsapp' }); res.end(); return; }
  if (url.pathname !== '/whatsapp') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Only the standalone WhatsApp demo is running. Visit /whatsapp to return.');
    return;
  }
  const p = url.searchParams;
  const body = renderWhatsApp({
    rows, demo: true, configured: false, canWrite: true, now,
    tab: p.get('tab') ?? '', contact: p.get('contact') ?? '',
    query: p.get('q') ?? '', filter: p.get('filter') ?? '',
    configChecks: configChecks({}),
  });
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(renderShell({
    session: { clientName: 'BharatERP Demo Company' }, accounts: [],
    active: 'whatsapp', whatsappVisible: true, gstVisible: false, body,
  }));
});
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error('Port ' + port + ' is already in use. Stop the other server or set WHATSAPP_DEMO_PORT to an unused port.');
  } else console.error('Could not launch WhatsApp demo:', error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log('BharatERP WhatsApp demo (no database, no Meta credentials)');
  console.log('Open http://127.0.0.1:' + port + '/whatsapp');
  console.log('Leave this terminal open. Press Ctrl+C to stop.');
});
