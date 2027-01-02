import { renderDashboard } from './dashboard.ts';
import { whatsappConfig } from '../domain/whatsapp.ts';
import { readInbox, replyToWhatsApp } from '../domain/whatsappInbox.ts';
import { configChecks, demoWhatsAppRows, renderWhatsApp } from './whatsapp.ts';
/**
 * Local review server for the reconciliation screen.
 * Spec: bank-and-reconciliation.md §14.1
 *
 * ⚠️ THIS HAS NO AUTHENTICATION AND IS NOT A PRODUCTION SERVER.
 *
 * It binds to 127.0.0.1 only and exists for one purpose: putting the
 * reconciliation workflow in front of a CA to find out whether it actually
 * saves them time (§16.2, §16.3). Those answers change the product, and no
 * amount of further engine work produces them.
 *
 * Deliberately dependency-free — node:http and server-rendered HTML. A build
 * step and a framework are commitments; this is a question being asked.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ownerPool, withFirm } from '../db/pool.ts';
import { reconciliationQueue } from '../domain/matching.ts';
import { importStatementFile } from '../domain/statement.ts';
import { parseStatementFile } from '../parse/statementFile.ts';
import { settleInvoiceFromBankLine, postBankCharge, postInterestCredit } from '../domain/banking.ts';
import { bankReconciliationStatement } from '../domain/brs.ts';
import { TEMPLATES } from '../parse/bankTemplates.ts';
import { renderShell, renderQueue, renderImport, renderBrs, renderAccounts,
         renderCashRegister } from './views.ts';
import { handleGst } from './gst.ts';
import { cashRegisterCheck } from '../reports/cashRegister.ts';

const PORT = Number(process.env.PORT ?? 4321);

/** Resolved once at boot so the screens need no login. */
interface Session {
  firmId: string;
  clientId: string;
  userId: string;
  clientName: string;
  role: string;
}

async function resolveSession(): Promise<Session> {
  const r = await ownerPool.query<Session & { firm_id: string; client_id: string;
                                              user_id: string; client_name: string; user_role: string }>(
    `SELECT c.firm_id, c.id AS client_id, c.name AS client_name,
            u.id AS user_id, u.role AS user_role
     FROM clients c JOIN LATERAL (
       SELECT id, role FROM users WHERE firm_id = c.firm_id AND (client_id IS NULL OR client_id = c.id)
       ORDER BY created_at, id LIMIT 1
     ) u ON true ORDER BY c.created_at, c.id LIMIT 1`);
  if (r.rowCount === 0) {
    throw new Error('no client found — run `npm run seed` first');
  }
  const row = r.rows[0]!;
  if (!row.user_id) throw new Error('the firm has no users — run `npm run seed` first');
  return {
    firmId: row.firm_id, clientId: row.client_id,
    userId: row.user_id, clientName: row.client_name, role: row.user_role,
  };
}

// ---------------------------------------------------------------------------

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // A statement file is small. Anything larger is a mistake or an attack.
    if (size > 8 * 1024 * 1024) throw new Error('upload exceeds the 8 MB limit');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const json = (res: ServerResponse, code: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    // No external requests, no framing, no sniffing. Cheap and worth having
    // even on a local tool.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
};

const html = (res: ServerResponse, code: number, body: string): void => {
  res.writeHead(code, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  });
  res.end(body);
};

// ---------------------------------------------------------------------------

async function bankAccounts(session: Session): Promise<Array<{
  id: string; bank_name: string; last4: string; kind: string;
}>> {
  // withFirm, not a raw connection. Setting app.firm_id with is_local=false on
  // a POOLED connection leaves the tenant context behind for whoever borrows it
  // next — harmless in a single-firm local tool, and exactly the leak the
  // helper exists to prevent. No reason to hand-roll the unsafe version.
  return withFirm(session.firmId, async (c) => {
    const r = await c.query(
      `SELECT id, bank_name, account_number_last4 AS last4, kind::text
       FROM bank_accounts WHERE client_id = $1 ORDER BY bank_name`,
      [session.clientId]);
    return r.rows;
  });
}

async function handle(
  req: IncomingMessage, res: ServerResponse, session: Session,
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  const accounts = await bankAccounts(session);
  const gstVisible = process.env.GST_LOCAL_PREVIEW === '1' &&
    ['ca_partner', 'ca_staff', 'owner', 'auditor'].includes(session.role);
  const whatsappVisible = process.env.WHATSAPP_LOCAL_PREVIEW !== '0' &&
    ['ca_partner', 'ca_staff', 'owner', 'auditor'].includes(session.role);
  const shell = (props: Omit<Parameters<typeof renderShell>[0], 'session' | 'accounts' | 'gstVisible' | 'whatsappVisible'>) =>
    renderShell({ session, accounts, gstVisible, whatsappVisible, ...props });
  if (whatsappVisible && (path === '/whatsapp' || path === '/whatsapp/reply')) {
    const canWrite = ['ca_partner','ca_staff','owner'].includes(session.role);
    let cfg: ReturnType<typeof whatsappConfig> | undefined;
    try {
      const candidate = whatsappConfig();
      if (candidate.firmId === session.firmId && candidate.clientId === session.clientId) cfg = candidate;
    } catch { /* An incomplete setup is a normal preview state. */ }
    if (req.method === 'GET' && path === '/whatsapp') {
      const demo = !cfg || url.searchParams.get('mode') === 'demo';
      const tab = url.searchParams.get('tab') ?? '';
      let rows = demo ? demoWhatsAppRows() : [];
      let error = false;
      if (!demo && cfg && tab !== 'setup') {
        try { rows = await readInbox(cfg,session); } catch { error = true; }
      }
      return html(res,200,shell({active:'whatsapp',body:renderWhatsApp({
        rows, demo, configured:Boolean(cfg), canWrite, tab, error,
        allowedSenders:cfg?.senders, configChecks:configChecks(),
        contact:url.searchParams.get('contact') ?? '', query:url.searchParams.get('q') ?? '',
        filter:url.searchParams.get('filter') ?? '', sent:url.searchParams.get('sent') === '1',
      })}));
    }
    if (req.method === 'POST' && path === '/whatsapp/reply') {
      if (!cfg || !canWrite || req.headers.origin !== url.origin ||
          !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return json(res,403,{error:'Same-origin authorized live form required'});
      try {
        const data = new URLSearchParams(await readBody(req));
        const recipient = data.get('recipient') ?? '';
        await replyToWhatsApp(cfg, session, recipient, data.get('body') ?? '');
        res.writeHead(303,{location:'/whatsapp?sent=1&contact='+encodeURIComponent(recipient)}); res.end(); return;
      } catch {
        return html(res,400,shell({active:'whatsapp',body:'<h1>Reply not confirmed</h1><p class="msg warn">Check your credentials, company access and reply window. If the provider received the send request, check Meta before retrying to avoid a duplicate message.</p><a class="button" href="/whatsapp">Back to inbox</a>'}));
      }
    }
    return json(res,405,{error:'Method not allowed'});
  }
  if (process.env.GST_LOCAL_PREVIEW === '1' && (path === '/gst' || path.startsWith('/gst/'))) {
    if (req.method === 'POST' && (req.headers.origin !== url.origin ||
        !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))) {
      return json(res, 403, { error: 'Same-origin form required' });
    }
    return handleGst(req, res, url, session, () => readBody(req), ['ca_partner', 'ca_staff'].includes(session.role),
      (code, body) => html(res, code, shell({ active: 'gst', body })));
  }

  // ---- pages --------------------------------------------------------------

  if (req.method === 'GET' && path === '/') {
    const body = await renderDashboard(session, url.searchParams.get('fy') ?? '', accounts.length, gstVisible);
    return html(res, 200, shell({ active: 'dashboard', body }));
  }

  if (req.method === 'GET' && path === '/accounts') {
    return html(res, 200, shell({
      active: 'accounts',
      body: renderAccounts(accounts),
    }));
  }

  if (req.method === 'GET' && path === '/reconcile') {
    const accountId = url.searchParams.get('account') ?? accounts[0]?.id;
    if (!accountId) {
      return html(res, 200, shell({
      active: 'reconcile',
        body: '<p class="empty">No bank account yet. Add one before reconciling.</p>',
      }));
    }
    const [queue, brs] = await Promise.all([
      reconciliationQueue(session.firmId, accountId),
      bankReconciliationStatement(session.firmId, accountId,
        new Date().toISOString().slice(0, 10)),
    ]);
    return html(res, 200, shell({
      active: 'reconcile', accountId,
      body: renderQueue(queue, brs, accountId),
    }));
  }

  if (req.method === 'GET' && path === '/import') {
    return html(res, 200, shell({
      active: 'import',
      body: renderImport({ accounts, banks: TEMPLATES.map((t) => t.bank) }),
    }));
  }

  if (req.method === 'GET' && path === '/brs') {
    const accountId = url.searchParams.get('account') ?? accounts[0]?.id;
    if (!accountId) return html(res, 404, 'no account');
    const asOf = url.searchParams.get('asOf') ?? new Date().toISOString().slice(0, 10);
    const brs = await bankReconciliationStatement(session.firmId, accountId, asOf);
    return html(res, 200, shell({
      active: 'brs', accountId,
      body: renderBrs(brs, accountId),
    }));
  }

  if (req.method === 'GET' && path === '/cash') {
    // Defaults to the current financial year to date. Review answer B3 says
    // firms work monthly at close, but a cash error found in July was usually
    // made in April, so the wider window is the more useful default.
    const today = new Date().toISOString().slice(0, 10);
    const from = url.searchParams.get('from')
      ?? `${Number(today.slice(0, 4)) - (today.slice(5, 7) < '04' ? 1 : 0)}-04-01`;
    const to = url.searchParams.get('to') ?? today;
    const check = await cashRegisterCheck(session.firmId, session.clientId, { from, to });
    return html(res, 200, shell({
      active: 'cash',
      body: renderCashRegister(check, from, to),
    }));
  }

  // ---- actions ------------------------------------------------------------

  if (req.method === 'POST' && path === '/api/preview') {
    const { fileText, bank } = JSON.parse(await readBody(req));
    try {
      const parse = parseStatementFile(fileText, { bank: bank || undefined });
      return json(res, 200, {
        ok: true,
        bank: parse.bank,
        rowCount: parse.rows.length,
        openingBalance: parse.openingBalance,
        closingBalance: parse.closingBalance,
        periodFrom: parse.periodFrom,
        periodTo: parse.periodTo,
        warnings: parse.warnings,
        skippedRows: parse.skippedRows,
        rows: parse.rows.slice(0, 12),
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (req.method === 'POST' && path === '/api/import') {
    const body = JSON.parse(await readBody(req));
    const outcome = await importStatementFile(session.firmId, {
      clientId: session.clientId,
      bankAccountId: body.bankAccountId,
      fileText: body.fileText,
      bank: body.bank || undefined,
      openingBalance: body.openingBalance || undefined,
      closingBalance: body.closingBalance || undefined,
      uploadedBy: session.userId,
    });
    return json(res, 200, {
      ok: outcome.result !== null,
      error: outcome.error,
      bank: outcome.parse.bank,
      imported: outcome.result?.imported ?? 0,
      duplicates: outcome.result?.duplicates ?? 0,
      arithmetic: outcome.result?.arithmetic ?? null,
      warnings: [...outcome.parse.warnings, ...(outcome.result?.warnings ?? [])],
    });
  }

  if (req.method === 'POST' && path === '/api/accept') {
    const body = JSON.parse(await readBody(req));
    try {
      const r = await settleInvoiceFromBankLine(session.firmId, {
        clientId: session.clientId,
        bankTransactionId: body.bankTransactionId,
        invoiceVoucherId: body.voucherId,
        amount: body.amount || undefined,
        treatShortfallAsTds: body.treatShortfallAsTds === true,
        matchType: body.matchType ?? 'manual',
        confidence: body.confidence ?? undefined,
        evidence: body.evidence ?? undefined,
        createdBy: session.userId,
      });
      return json(res, 200, { ok: true, ...r });
    } catch (e) {
      return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (req.method === 'POST' && path === '/api/classify') {
    const body = JSON.parse(await readBody(req));
    try {
      if (body.kind === 'bank_charge') {
        const r = await postBankCharge(session.firmId, {
          clientId: session.clientId,
          bankTransactionId: body.bankTransactionId,
          amount: body.amount,
          gstAmount: body.gstAmount || '0',
          createdBy: session.userId,
        });
        return json(res, 200, { ok: true, ...r });
      }
      if (body.kind === 'interest') {
        const r = await postInterestCredit(session.firmId, {
          clientId: session.clientId,
          bankTransactionId: body.bankTransactionId,
          grossInterest: body.grossInterest,
          createdBy: session.userId,
        });
        return json(res, 200, { ok: true, ...r });
      }
      return json(res, 400, { ok: false, error: `unknown classification "${body.kind}"` });
    } catch (e) {
      return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (req.method === 'POST' && path === '/api/ignore') {
    const body = JSON.parse(await readBody(req));
    try {
      await withFirm(session.firmId, (c) => c.query(
        'UPDATE bank_transactions SET is_ignored = true WHERE id = $1',
        [body.bankTransactionId]));
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return html(res, 404, shell({
      active: '',
    body: `<p class="empty">No route for <code>${path.replace(/[<>&]/g, '')}</code>.</p>`,
  }));
}

// ---------------------------------------------------------------------------

const session = await resolveSession();

createServer((req, res) => {
  handle(req, res, session).catch((e) => {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`  ${req.method} ${req.url} — ${message}`);
    if (!res.headersSent) json(res, 500, { ok: false, error: message });
    else res.end();
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`\n  BharatERP review server`);
  console.log(`  http://127.0.0.1:${PORT}`);
  console.log(`  firm ${session.firmId}`);
  console.log(`  client ${session.clientName}`);
  console.log(`\n  No authentication. Localhost only. Not for production.\n`);
});
