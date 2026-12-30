import { readXlsxSheet, serialToIsoDate } from '../parse/xlsx.ts';
import { parseStatementJson } from './gstReconciliation.ts';

export function parseGstWorkbook(original: Buffer, gstin: string, period: string) {
  const [header, ...rows] = readXlsxSheet(original);
  const names = header?.map(name => name.trim().toLowerCase()) ?? [];
  const required = ['supplier gstin', 'document number', 'document date', 'document type', 'taxable value'];
  if (required.some(name => names.indexOf(name) < 0 || names.indexOf(name) !== names.lastIndexOf(name))) {
    throw new Error('Expected a GST workbook with unique columns: ' + required.join(', '));
  }
  const details = { b2b: [] as unknown[], cdnr: [] as unknown[] };
  const lineNumbers = { b2b: [] as number[], cdnr: [] as number[] };
  for (const [index, row] of rows.entries()) {
    if (!row.some(cell => cell.trim())) continue;
    const get = (column: string) => row[names.indexOf(column)]?.trim() ?? '';
    if (get('recipient gstin') && get('recipient gstin') !== gstin) throw new Error('Recipient GSTIN differs from registration');
    if (get('statement period') && get('statement period') !== period) throw new Error('Statement period differs from accounting period');
    const type = get('document type').toUpperCase();
    const section = type === 'INVOICE' ? 'b2b' : 'cdnr';
    const date = get('document date');
    const iso = /^\d+$/.test(date) ? serialToIsoDate(Number(date)) : date;
    const portalDate = iso?.match(/^\d{4}-\d{2}-\d{2}$/) ? iso.split('-').reverse().join('-') : date;
    const doc = {
      inum: get('document number'), ntnum: get('document number'), dt: portalDate, ntdt: portalDate,
      typ: type === 'CREDIT NOTE' ? 'C' : type === 'DEBIT NOTE' ? 'D' : '',
      txval: get('taxable value'), igst: get('igst') || '0', cgst: get('cgst') || '0',
      sgst: get('sgst') || '0', cess: get('cess') || '0',
    };
    details[section].push({ ctin: get('supplier gstin'), [section === 'b2b' ? 'inv' : 'nt']: [doc] });
    lineNumbers[section].push(index + 2);
  }
  const parsed = parseStatementJson(JSON.stringify({ docdata: details }), gstin, period);
  const spreadsheetRef = (value: string) => value.replace(/^(b2b|cdnr)\/(\d+)\/1/, (_, section: keyof typeof lineNumbers, index: string) =>
    'worksheet row ' + lineNumbers[section][Number(index) - 1]);
  return {
    rows: parsed.rows.map(row => ({ ...row, id: spreadsheetRef(row.id) })),
    errors: parsed.errors.map(spreadsheetRef),
    duplicates: parsed.duplicates.map(spreadsheetRef),
    unsupported: parsed.unsupported,
  };
}
