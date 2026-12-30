import { parseGstWorkbook } from './gstWorkbook.ts';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withFirm } from '../db/pool.ts';
import { parseStatementJson, reconcile, type GstDocument } from './gstReconciliation.ts';

export interface GstActor { firmId: string; clientId: string; userId: string }
export interface GstScope { registrationId: string; periodId: string }
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const readers = ['ca_partner', 'ca_staff', 'owner', 'auditor'];
const writers = ['ca_partner', 'ca_staff'];
export class GstAccessError extends Error {}

function authorized<T>(actor: GstActor, write: boolean, fn: (c: PoolClient) => Promise<T>) {
  return withFirm(actor.firmId, async c => {
    const user = await c.query<{ role: string }>(
      'SELECT role FROM users WHERE id = $1 AND firm_id = $2 AND (client_id IS NULL OR client_id = $3)',
      [actor.userId, actor.firmId, actor.clientId]);
    if (!(write ? writers : readers).includes(user.rows[0]?.role ?? '')) {
      throw new GstAccessError('GST workspace access denied');
    }
    return fn(c);
  });
}

export function gstOptions(actor: GstActor) {
  return authorized(actor, false, async c => ({
    registrations: (await c.query('SELECT id, gstin FROM client_registrations WHERE client_id = $1 ORDER BY gstin', [actor.clientId])).rows,
    periods: (await c.query("SELECT id, to_char(start_date, 'YYYY-MM') AS period FROM accounting_periods WHERE client_id = $1 ORDER BY start_date DESC", [actor.clientId])).rows,
  }));
}

async function assertScope(c: PoolClient, actor: GstActor, scope: GstScope) {
  const result = await c.query<{ gstin: string; period: string }>(
    `SELECT r.gstin, to_char(p.start_date, 'YYYY-MM') AS period
       FROM client_registrations r JOIN accounting_periods p
         ON r.client_id = p.client_id
      WHERE r.id = $1 AND p.id = $2 AND r.client_id = $3 AND r.firm_id = $4
        AND r.effective_from <= p.end_date
        AND (r.cancelled_on IS NULL OR r.cancelled_on >= p.start_date)`,
    [scope.registrationId, scope.periodId, actor.clientId, actor.firmId]);
  if (!result.rows[0]) throw new GstAccessError('GST registration or period unavailable');
  return result.rows[0];
}

type Parsed = ReturnType<typeof parseStatementJson>;
export function gstUpload(actor: GstActor, scope: GstScope, filename: string, original: Buffer,
  confirmation?: { digest: string; acceptExclusions: boolean }) {
  return authorized(actor, true, async c => {
    const { gstin, period } = await assertScope(c, actor, scope);
    const parsed = filename.toLowerCase().endsWith('.xlsx')
      ? parseGstWorkbook(original, gstin, period)
      : parseStatementJson(original.toString('utf8').replace(/^\uFEFF/, ''), gstin, period);
    const hash = digest(original);
    if (!confirmation) return { ...parsed, digest: hash };
    if (confirmation.digest !== hash) throw new Error('Preview the uploaded file before confirming');
    if ((parsed.errors.length || parsed.unsupported.length) && !confirmation.acceptExclusions) {
      throw new Error('Confirm the listed exclusions before importing');
    }
    if (!parsed.rows.length) throw new Error('The statement has no supported valid documents');
    const key = [scope.registrationId, scope.periodId, hash];
    await c.query(`INSERT INTO gst_statements
      (firm_id, registration_id, period_id, imported_by, digest, filename, original, parsed)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (registration_id, period_id, digest) DO NOTHING`,
    [actor.firmId, ...key.slice(0, 2), actor.userId, hash, filename, original, JSON.stringify(parsed)]);
    const result = await c.query('SELECT id FROM gst_statements WHERE registration_id = $1 AND period_id = $2 AND digest = $3', key);
    return { id: result.rows[0].id as string };
  });
}

export function gstStatements(actor: GstActor, scope: GstScope) {
  return authorized(actor, false, async c => {
    await assertScope(c, actor, scope);
    return (await c.query(`SELECT id, filename, created_at, digest,
      jsonb_array_length(parsed->'rows') AS row_count FROM gst_statements
      WHERE registration_id = $1 AND period_id = $2 ORDER BY created_at DESC, id`,
    [scope.registrationId, scope.periodId])).rows;
  });
}

async function statement(c: PoolClient, actor: GstActor, id: string) {
  const result = await c.query<GstScope & { parsed: Parsed; filename: string; original: Buffer; digest: string }>(
    `SELECT s.registration_id AS "registrationId", s.period_id AS "periodId", s.parsed,
            s.filename, s.original, s.digest
       FROM gst_statements s JOIN client_registrations r ON r.id = s.registration_id
      WHERE s.id = $1 AND r.client_id = $2`, [id, actor.clientId]);
  const source = result.rows[0];
  if (!source) throw new GstAccessError('Statement unavailable');
  await assertScope(c, actor, source);
  return source;
}

async function books(c: PoolClient, actor: GstActor, scope: GstScope, rows: GstDocument[]) {
  const numbers = [...new Set(rows.map(row => row.number.trim().toUpperCase()))];
  const result = await c.query<GstDocument & { in_period: boolean }>(`
    SELECT v.id, trim(b.supplier_gstin) AS gstin, b.bill_number AS number,
           b.bill_date::text AS date, 'invoice' AS type, b.taxable_value::text AS taxable,
           b.total_igst::text AS igst, b.total_cgst::text AS cgst, b.total_sgst::text AS sgst,
           b.total_cess::text AS cess, v.posting_date BETWEEN p.start_date AND p.end_date AS in_period
      FROM purchase_bills b JOIN vouchers v ON v.id = b.voucher_id AND v.client_id = b.client_id
      JOIN accounting_periods p ON p.id = $1 AND p.client_id = b.client_id
     WHERE b.registration_id = $2 AND b.client_id = $3 AND b.supplier_gstin IS NOT NULL
       AND v.status = 'posted' AND v.reverses_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM vouchers rev WHERE rev.reverses_id = v.id AND rev.status = 'posted')
       AND (v.posting_date BETWEEN p.start_date AND p.end_date
         OR (v.posting_date < p.start_date AND upper(trim(b.bill_number)) = ANY($4::text[])))
     ORDER BY v.id`, [scope.periodId, scope.registrationId, actor.clientId, numbers]);
  const reported = new Set(rows.map(r => JSON.stringify([r.gstin, r.number.trim().toUpperCase(), r.date, r.type])));
  return result.rows.filter(r => r.in_period ||
    reported.has(JSON.stringify([r.gstin, r.number.trim().toUpperCase(), r.date, r.type])));
}

export function gstRun(actor: GstActor, statementId: string) {
  return authorized(actor, true, async c => {
    const source = await statement(c, actor, statementId);
    const input = await books(c, actor, source, source.parsed.rows);
    const hash = digest(JSON.stringify(input));
    const output = reconcile(input, source.parsed.rows);
    await c.query(`INSERT INTO gst_runs (firm_id, statement_id, created_by, books_digest, tolerance_paise, results)
      VALUES ($1,$2,$3,$4,0,$5) ON CONFLICT (statement_id, books_digest, tolerance_paise) DO NOTHING`,
    [actor.firmId, statementId, actor.userId, hash, JSON.stringify(output)]);
    return (await c.query('SELECT id FROM gst_runs WHERE statement_id = $1 AND books_digest = $2 AND tolerance_paise = 0',
      [statementId, hash])).rows[0].id as string;
  });
}

async function scopedRun(c: PoolClient, actor: GstActor, id: string) {
  const run = (await c.query<{ statement_id: string; books_digest: string; created_at: Date; results: ReturnType<typeof reconcile> }>(
    'SELECT statement_id, books_digest, created_at, results FROM gst_runs WHERE id = $1', [id])).rows[0];
  if (!run) throw new GstAccessError('Run unavailable');
  return { run, source: await statement(c, actor, run.statement_id) };
}

export function gstReadRun(actor: GstActor, id: string) {
  return authorized(actor, false, async c => {
    const { run, source } = await scopedRun(c, actor, id);
    const scope = await assertScope(c, actor, source);
    const current = await books(c, actor, source, source.parsed.rows);
    const events = (await c.query<{ result_index: number; action: string; comment: string; created_at: Date; user_id: string }>(
      'SELECT result_index, action, comment, created_at, user_id FROM gst_review_events WHERE run_id = $1 ORDER BY id', [id])).rows;
    return { results: run.results, createdAt: run.created_at, statementId: run.statement_id,
      filename: source.filename, digest: source.digest, ...scope, events,
      stale: run.books_digest !== digest(JSON.stringify(current)) };
  });
}

export function gstReview(actor: GstActor, id: string, index: number, action: string, comment: string) {
  return authorized(actor, true, async c => {
    const { run } = await scopedRun(c, actor, id);
    if (!Number.isInteger(index) || !run.results[index] || run.results[index]?.status === 'Fully matched') {
      throw new Error('Select a discrepancy');
    }
    if (!['resolve', 'reopen'].includes(action) || !comment.trim() || comment.trim().length > 2000) {
      throw new Error('A review action and comment are required');
    }
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1), $2)', [id, index]);
    const last = (await c.query<{ action: string }>(
      'SELECT action FROM gst_review_events WHERE run_id = $1 AND result_index = $2 ORDER BY id DESC LIMIT 1',
      [id, index])).rows[0]?.action;
    if (last === action) return;
    if (action === 'reopen' && last !== 'resolve') throw new Error('Resolve the discrepancy before reopening it');
    await c.query(`INSERT INTO gst_review_events (firm_id,run_id,result_index,user_id,action,comment)
      VALUES ($1,$2,$3,$4,$5,$6)`, [actor.firmId, id, index, actor.userId, action, comment.trim()]);
  });
}

export function gstOriginal(actor: GstActor, statementId: string) {
  return authorized(actor, false, async c => {
    const { filename, original } = await statement(c, actor, statementId);
    return { filename, original };
  });
}

export function gstVoucher(actor: GstActor, runId: string, voucherId: string) {
  return authorized(actor, false, async c => {
    const { run, source } = await scopedRun(c, actor, runId);
    if (!run.results.some(row => row.book?.id === voucherId)) throw new GstAccessError('Voucher unavailable');
    const result = await c.query(`SELECT v.voucher_number, v.posting_date::text, v.status,
      b.bill_number, b.bill_date::text, b.supplier_legal_name, b.taxable_value::text,
      b.total_igst::text, b.total_cgst::text, b.total_sgst::text, b.total_cess::text
      FROM vouchers v JOIN purchase_bills b ON b.voucher_id = v.id
      WHERE v.id = $1 AND v.client_id = $2 AND b.registration_id = $3`,
    [voucherId, actor.clientId, source.registrationId]);
    if (!result.rows[0]) throw new GstAccessError('Voucher unavailable');
    return result.rows[0] as Record<string, string>;
  });
}
export function gstDashboardQueue(actor: GstActor, year: string) {
  return authorized(actor, false, async c => (await c.query<{
    id: string; gstin: string; period: string; filename: string; open_count: number;
  }>(`
    WITH latest AS (
      SELECT DISTINCT ON (s.registration_id, s.period_id) r.id, s.filename, r.results,
             cr.gstin, p.label AS period
        FROM gst_runs r JOIN gst_statements s ON s.id = r.statement_id
        JOIN client_registrations cr ON cr.id = s.registration_id
        JOIN accounting_periods p ON p.id = s.period_id AND p.client_id = cr.client_id
        JOIN fiscal_years fy ON fy.id = p.fiscal_year_id
       WHERE cr.client_id = $1 AND fy.label = $2
       ORDER BY s.registration_id, s.period_id, s.created_at DESC, r.created_at DESC, r.id DESC
    )
    SELECT id, gstin, period, filename, (
      SELECT count(*)::int
      FROM jsonb_array_elements(results) WITH ORDINALITY AS result(row, position)
      WHERE row->>'status' <> 'Fully matched' AND COALESCE((
        SELECT action FROM gst_review_events e
        WHERE e.run_id = latest.id AND e.result_index = result.position - 1
        ORDER BY e.id DESC LIMIT 1
      ), '') <> 'resolve'
    ) AS open_count
    FROM latest ORDER BY open_count DESC, period DESC, id LIMIT 8`, [actor.clientId, year])).rows);
}
