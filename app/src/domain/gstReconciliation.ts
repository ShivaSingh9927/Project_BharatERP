import { money, paise } from './tax.ts';

export const components = ['taxable', 'igst', 'cgst', 'sgst', 'cess'] as const;
type Amounts = Record<typeof components[number], string>;
export type DocumentType = 'invoice' | 'credit_note' | 'debit_note';
export interface GstDocument extends Amounts {
  id: string;
  gstin: string;
  number: string;
  date: string;
  type: DocumentType;
}
const values = (amounts: (key: typeof components[number]) => string): Amounts =>
  Object.fromEntries(components.map(key => [key, amounts(key)])) as Amounts;

const numberKey = (doc: GstDocument) => doc.number.trim().toUpperCase();
const groupKey = (doc: GstDocument) => JSON.stringify([doc.gstin, doc.type]);
const identity = (doc: GstDocument) => JSON.stringify([groupKey(doc), numberKey(doc), doc.date]);

export function reconcile(books: GstDocument[], statement: GstDocument[], tolerance = 0n) {
  function index(rows: GstDocument[], key: (doc: GstDocument) => string) {
    const groups = new Map<string, GstDocument[]>();
    for (const row of rows) {
      const id = key(row);
      const group = groups.get(id);
      if (group) group.push(row);
      else groups.set(id, [row]);
    }
    return groups;
  }
  function result(status: string, book?: GstDocument, row?: GstDocument, candidates: string[] = []) {
    return { status, book, statement: row, candidates,
      differences: values(key => money(paise(row?.[key] ?? '0') - paise(book?.[key] ?? '0'))) };
  }
  const matched = [];
  const unusedBooks = [];
  const unusedRows = [];
  const bookIndex = index(books, identity);
  const rowIndex = index(statement, identity);
  for (const key of new Set([...bookIndex.keys(), ...rowIndex.keys()])) {
    const a = bookIndex.get(key) ?? [];
    const b = rowIndex.get(key) ?? [];
    if (a.length > 1 || b.length > 1) {
      matched.push(...a.map(book => result('Potential duplicate', book, undefined, b.map(row => row.id))));
      matched.push(...b.map(row => result('Potential duplicate', undefined, row, a.map(book => book.id))));
    } else if (a[0] && b[0]) {
      const pair = result('Fully matched', a[0], b[0]);
      const outside = (key: typeof components[number]) => {
        const delta = paise(pair.differences[key]);
        return delta < -tolerance || delta > tolerance;
      };
      if (outside('taxable')) pair.status = 'Amount mismatch';
      else if (components.slice(1).some(outside)) pair.status = 'Tax mismatch';
      matched.push(pair);
    } else if (a[0]) unusedBooks.push(a[0]);
    else if (b[0]) unusedRows.push(b[0]);
  }
  const candidateKey = (doc: GstDocument) => JSON.stringify([
    groupKey(doc), doc.date, ...components.map(key => money(paise(doc[key]))),
  ]);
  const candidateBooks = index(unusedBooks, candidateKey);
  const candidateRows = index(unusedRows, candidateKey);
  const linked = new Set<string>();
  for (const row of unusedRows) {
    const key = candidateKey(row);
    const candidates = candidateBooks.get(key) ?? [];
    if (candidates.length === 1 && candidateRows.get(key)?.length === 1) {
      const book = candidates[0]!;
      linked.add(book.id);
      matched.push(result('Invoice number mismatch', book, row, [book.id]));
    } else {
      matched.push(result(candidates.length ? 'Probable match' : 'Missing in purchases',
        undefined, row, candidates.map(book => book.id)));
    }
  }
  for (const book of unusedBooks) {
    if (!linked.has(book.id)) matched.push(result('Missing in GSTR-2B', book));
  }
  return matched;
}

export function parseStatementJson(input: string, gstin: string, period: string) {
  const root = JSON.parse(input);
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('Expected a statement object');
  const [year = "", month = ""] = period.split('-');
  if (root.gstin != null && root.gstin !== gstin) throw new Error('Recipient GSTIN differs from registration');
  if (root.rtnprd != null && root.rtnprd !== month + year) throw new Error('Statement period differs from accounting period');
  const data = root.docdata;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected portal docdata');
  const rows: GstDocument[] = [];
  const errors: string[] = [];
  const unsupported = Object.keys(data).filter(key => !['b2b', 'cdnr'].includes(key));
  for (const section of ['b2b', 'cdnr']) {
    const suppliers = data[section];
    if (suppliers === undefined) continue;
    if (!Array.isArray(suppliers)) { errors.push(section + ': invalid supplier list'); continue; }
    for (const [supplierIndex, supplier] of suppliers.entries()) {
      const docs = supplier?.[section === 'b2b' ? 'inv' : 'nt'];
      if (!Array.isArray(docs)) { errors.push(section + ' supplier ' + (supplierIndex + 1) + ': invalid document list'); continue; }
      for (const [rowIndex, doc] of docs.entries()) {
        const id = [section, supplierIndex + 1, rowIndex + 1].join('/');
        try {
          const supplierGstin = supplier.ctin;
          if (typeof supplierGstin !== 'string' || !/^\d{2}[A-Z0-9]{13}$/.test(supplierGstin)) throw new Error('Invalid supplier GSTIN');
          const number = section === 'b2b' ? doc.inum : doc.ntnum;
          if (typeof number !== 'string' || !number.trim()) throw new Error('Missing document number');
          const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(section === 'b2b' ? doc.dt : doc.ntdt);
          if (!parts) throw new Error('Expected document date in DD-MM-YYYY format');
          const date = [parts[3], parts[2], parts[1]].join('-');
          if (new Date(date).toISOString().slice(0, 10) !== date) throw new Error('Invalid document date');
          const type = section === 'b2b' ? 'invoice' : doc.typ === 'C' ? 'credit_note' : doc.typ === 'D' ? 'debit_note' : null;
          if (!type) throw new Error('Unknown note type');
          const fields = { taxable: 'txval', igst: 'igst', cgst: 'cgst', sgst: 'sgst', cess: 'cess' };
          const amounts = values(key => {
            const raw = doc[fields[key]] ?? (key === 'taxable' ? '' : 0);
            if (!/^-?\d{1,16}(\.\d{1,2})?$/.test(String(raw))) throw new Error('Invalid ' + key);
            const amount = paise(String(raw));
            if (type !== 'credit_note' && amount < 0n) throw new Error('Unexpected negative ' + key);
            return money(type === 'credit_note' && amount > 0n ? -amount : amount);
          });
          rows.push({ id, gstin: supplierGstin, number, date, type, ...amounts });
        } catch (error) {
          errors.push(id + ': ' + (error instanceof Error ? error.message : 'Invalid row'));
        }
      }
    }
  }
  const seen = new Set<string>();
  const duplicates = rows.filter(row => {
    const key = identity(row);
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  }).map(row => row.id);
  return { rows, errors, unsupported, duplicates };
}
