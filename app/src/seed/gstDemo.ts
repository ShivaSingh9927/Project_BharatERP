import { writeFileSync } from 'node:fs';
import { closePools, ownerPool, withFirm } from '../db/pool.ts';
import { createBill } from '../domain/bills.ts';
import { gstinCheckDigit } from '../domain/gstin.ts';
import { registerGstin } from './index.ts';

try {
  if (process.env.GST_LOCAL_PREVIEW !== '1') throw new Error('Enable GST_LOCAL_PREVIEW for the synthetic demo');
  const connection = new URL(process.env.DATABASE_URL ?? '');
  if (connection.hostname !== '127.0.0.1' || connection.port !== '55432') throw new Error('Use the isolated local database');
  const actor = (await ownerPool.query(`SELECT c.firm_id, c.id AS client_id, u.id AS user_id
    FROM clients c JOIN users u ON u.firm_id = c.firm_id
    WHERE c.name = 'Shree Ram Trading Company' AND u.email = 'ca@sharma-associates.test'
    LIMIT 1`)).rows[0];
  if (!actor) throw new Error('Seed the local demo company first');
  const gstin = (prefix: string) => prefix + gstinCheckDigit(prefix);
  const buyer = gstin('27AAPFB1111L1Z');
  const supplier = gstin('29AABCS2222M1Z');
  const { firm_id: firm, client_id: client, user_id: user } = actor;
  await registerGstin(firm, client, buyer);
  const { party, purchase } = await withFirm(firm, async c => {
    const accounts = (await c.query("SELECT id, name FROM accounts WHERE client_id = $1 AND name IN ('Creditors','Purchases')",
      [client])).rows;
    const existing = (await c.query("SELECT id FROM parties WHERE client_id = $1 AND gstin = $2 AND name = 'GST synthetic supplier'",
      [client, supplier])).rows[0];
    const party = existing ?? (await c.query(`INSERT INTO parties
      (firm_id,client_id,party_type,name,legal_name,gstin,gst_category,state_code,ledger_account_id,created_by)
      VALUES ($1,$2,'supplier','GST synthetic supplier','GST synthetic supplier',$3,'registered_regular','29',$4,$5) RETURNING id`,
    [firm, client, supplier, accounts.find(a => a.name === 'Creditors')?.id, user])).rows[0];
    return { party: party.id, purchase: accounts.find(a => a.name === 'Purchases')?.id };
  });
  const posted = await withFirm(firm, async c => (await c.query(
    "SELECT voucher_id FROM purchase_bills WHERE client_id = $1 AND party_id = $2 AND bill_number = 'GST-DEMO-1'",
    [client, party])).rows[0]);
  if (!posted) {
    await createBill(firm, { clientId: client, partyId: party, billNumber: 'GST-DEMO-1', billDate: '2026-04-05',
      placeOfSupply: '27', createdBy: user, lines: [{ description: 'Synthetic supplies', unitPrice: '10000',
        gstRate: '18', expenseAccountId: purchase }] });
  }
  const output = process.argv[2];
  if (!output) throw new Error('Supply a path for the synthetic JSON fixture');
  writeFileSync(output, JSON.stringify({
    gstin: buyer, rtnprd: '042026', docdata: { b2b: [{ ctin: supplier,
      inv: [{ inum: 'GST-DEMO-1', dt: '05-04-2026', txval: 12000, igst: 2160 }] }] },
  }), { flag: 'wx' });
  console.log('Use GST registration %s, accounting period 2026-04, and statement %s', buyer, output);
} finally {
  await closePools();
}
