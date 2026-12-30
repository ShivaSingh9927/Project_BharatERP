import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { closePools, withFirm } from '../src/db/pool.ts';
import { createBill } from '../src/domain/bills.ts';
import { gstinCheckDigit } from '../src/domain/gstin.ts';
import { parseStatementJson, reconcile } from '../src/domain/gstReconciliation.ts';
import { gstOriginal, gstOptions, gstReadRun, gstReview, gstRun, gstUpload } from '../src/domain/gstWorkspace.ts';
import { registerGstin, seedTenant } from '../src/seed/index.ts';

const gstin = (prefix: string) => prefix + gstinCheckDigit(prefix);
const buyer = gstin('27AAPFB1111L1Z');
const supplier = gstin('29AABCS2222M1Z');
const source = {
  gstin: buyer, rtnprd: '042026',
  docdata: { b2b: [{ ctin: supplier, inv: [{ inum: 'GST-DEMO-1', dt: '05-04-2026', txval: 12000, igst: 2160 }] }] },
};
const seed = () => seedTenant({ firmName: 'GST test ' + randomUUID(), clientName: 'GST synthetic',
  userEmail: randomUUID() + '@test.local', startYear: 2026 });
afterAll(closePools);

it('reconciles posted bills without changing the voucher or losing reviews', async () => {
  const actor = await seed();
  const other = await seed();
  await registerGstin(actor.firmId, actor.clientId, buyer);
  const options = await gstOptions(actor);
  const scope = { registrationId: options.registrations[0].id,
    periodId: options.periods.find(p => p.period === '2026-04').id };
  const party = await withFirm(actor.firmId, async c => (await c.query(
    `INSERT INTO parties (firm_id,client_id,party_type,name,legal_name,gstin,gst_category,state_code,ledger_account_id,created_by)
     VALUES ($1,$2,'supplier','GST supplier','GST supplier',$3,'registered_regular','29',$4,$5) RETURNING id`,
    [actor.firmId, actor.clientId, supplier, actor.accounts.Creditors, actor.userId])).rows[0].id);
  const post = (billNumber: string) => createBill(actor.firmId, {
    clientId: actor.clientId, partyId: party, billNumber, billDate: '2026-04-05', placeOfSupply: '27',
    createdBy: actor.userId, lines: [{ description: 'Synthetic supplies', unitPrice: '10000',
      gstRate: '18', expenseAccountId: actor.accounts.Purchases! }],
  });
  const voucher = await post('GST-DEMO-1');
  const snapshot = () => withFirm(actor.firmId, async c => (await c.query(
    'SELECT to_jsonb(b) AS bill, to_jsonb(v) AS voucher FROM purchase_bills b JOIN vouchers v ON v.id=b.voucher_id WHERE v.id=$1',
    [voucher.voucherId])).rows[0]);
  const before = await snapshot();
  const file = Buffer.from(JSON.stringify(source));
  const preview = await gstUpload(actor, scope, 'synthetic.json', file);
  expect(preview).toMatchObject({ errors: [], unsupported: [] });
  if (!('digest' in preview)) throw new Error('Expected preview');
  const confirmed = { digest: preview.digest, acceptExclusions: false };
  const imported = await gstUpload(actor, scope, 'synthetic.json', file, confirmed);
  expect(await gstUpload(actor, scope, 'copy.json', file, confirmed)).toEqual(imported);
  const id = await gstRun(actor, imported.id!);
  const run = await gstReadRun(actor, id);
  expect(run.results).toMatchObject([{ status: 'Amount mismatch', book: { id: voucher.voucherId, taxable: '10000.00', igst: '1800.00' },
    differences: { taxable: '2000.00', igst: '360.00' } }]);
  await gstReview(actor, id, 0, 'resolve', 'Verified with supplier');
  expect(await gstRun(actor, imported.id!)).toBe(id);
  expect((await gstReadRun(actor, id)).events).toMatchObject([{ action: 'resolve', comment: 'Verified with supplier' }]);
  await expect(gstReadRun(other, id)).rejects.toThrow('Run unavailable');
  await expect(gstOriginal(other, imported.id!)).rejects.toThrow('Statement unavailable');
  const restrictedUser = await withFirm(actor.firmId, async c => (await c.query(
    `INSERT INTO users (firm_id,client_id,email,display_name,role)
     VALUES ($1,$2,$3,'Scoped owner','owner') RETURNING id`,
    [actor.firmId, actor.clientId, randomUUID() + '@test.local'])).rows[0].id);
  await expect(gstReadRun({ ...actor, clientId: other.clientId, userId: restrictedUser }, id))
    .rejects.toThrow('GST workspace access denied');
  expect(await snapshot()).toEqual(before);
  await post('GST-DEMO-2');
  expect((await gstReadRun(actor, id)).stale).toBe(true);
});

it('flags unsupported sections and duplicates and preserves the sign of credit notes', () => {
  const detail = source.docdata.b2b[0]!;
  const input = { ...source, docdata: { b2b: [detail, detail], isd: [],
    cdnr: [{ ctin: supplier, nt: [{ ntnum: 'CN1', ntdt: '05-04-2026', typ: 'C', txval: 120, igst: 21.6 }] }] } };
  const result = parseStatementJson(JSON.stringify(input), buyer, '2026-04');
  expect(result.unsupported).toEqual(['isd']);
  expect(result.duplicates).toEqual(['b2b/2/1']);
  expect(result.rows[2]).toMatchObject({ type: 'credit_note', taxable: '-120.00', igst: '-21.60' });
  expect(reconcile([], result.rows).filter(r => r.status === 'Potential duplicate')).toHaveLength(2);
  expect(() => parseStatementJson(JSON.stringify(input), buyer, '2026-05')).toThrow('period differs');
  expect(() => parseStatementJson(JSON.stringify(input), supplier, '2026-04')).toThrow('GSTIN differs');
  const row = result.rows[0]!;
  const candidates = [{ ...row, id: 'A', number: 'A' }, { ...row, id: 'B', number: 'B' }];
  expect(reconcile(candidates, [row])[0]).toMatchObject({ status: 'Probable match', candidates: ['A', 'B'] });
});

import { parseGstWorkbook } from '../src/domain/gstWorkbook.ts';
import { exportWorkbook } from '../src/reports/xlsxExport.ts';
import { readXlsxSheet } from '../src/parse/xlsx.ts';

it('reads mapped XLSX columns and round-trips an XLSX report', () => {
  const grid = [
    ['Document type', 'IGST', 'Document date', 'Document number', 'Taxable value', 'Supplier GSTIN'],
    ['Invoice', '2160.00', '2026-04-05', '=DEMO-1', '12000.00', supplier],
  ];
  const file = exportWorkbook(grid);
  expect(readXlsxSheet(file)).toEqual(grid);
  expect(parseGstWorkbook(file, buyer, '2026-04').rows).toMatchObject([
    { id: 'worksheet row 2', type: 'invoice', number: '=DEMO-1', taxable: '12000.00', igst: '2160.00' },
  ]);
});
