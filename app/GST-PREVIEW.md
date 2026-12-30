# GST reconciliation local preview

Apply the forward-only migration with `npm.cmd run migrate` from the app directory using the isolated development database. Set `GST_LOCAL_PREVIEW=1` in the server environment before launching `npm.cmd run web`. The existing loopback server selects its seeded company and user at startup. The GST service checks that actor's firm, company assignment, role, registration, and period for every scoped operation. CA partners and CA staff can import, run, and review. Owners and auditors can read and export.

The module stores original statement bytes, their SHA-256 checksum, import diagnostics, immutable run snapshots, and append-only review events. Posted vouchers and purchase ITC fields stay untouched. Books use voucher posting dates for the accounting period. An earlier posted purchase also participates when a statement identifies it by GSTIN, document type, number, and document date. Runs use a fixed zero-paise tolerance and compare signed statement minus books amounts.

## Imports

The JSON preview accepts the `docdata.b2b` and `docdata.cdnr` layouts implemented by the parser. Other sections are shown as exclusions. Verify coverage against representative portal files before rollout. The supported XLSX layout uses the first sheet and a header in the first row. Columns can appear in any order. Required columns are Supplier GSTIN, Document Number, Document Date, Document Type, and Taxable Value. Use Invoice, Credit Note, or Debit Note for the type. Optional columns are IGST, CGST, SGST, Cess, Recipient GSTIN, and Statement Period (YYYY-MM). Keep document numbers as text to retain leading zeros.

## Synthetic demo

On a fresh local seeded database at 127.0.0.1:55432, run `node --import tsx src/seed/gstDemo.ts <new-json-path>` with the preview flag and explicit local database URLs. Use GST registration 27AAPFB1111L1ZJ and April 2026 in the GST workspace. Import the generated JSON and run reconciliation. The report should show an Amount mismatch with taxable difference 2000.00 and IGST difference 360.00. Resolve it with a comment, reconcile the same statement again, and export the result.

## Rollout and rollback

Keep the preview flag off in shared and production environments. A production rollout requires an authenticated session and company selector integration, representative portal-format validation, and a purchase-side note source. The existing purchase-bill service posts invoices. The importer handles supplier credit and debit notes, but the books adapter cannot link them to a canonical purchase note today.

To roll back the UI, unset `GST_LOCAL_PREVIEW` and restart the server. The additive migration can remain applied, preserving statement files and review history. The project migration runner applies forward changes only. If physical schema removal is required, back up and verify these records first, then deploy a separately reviewed forward migration that drops `gst_review_events`, `gst_runs`, and `gst_statements` in that order.

GSTR-2A, return drafts, notices, challans, deadlines, assistant tools, and the GSP provider are future work.
