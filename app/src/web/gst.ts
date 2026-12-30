import { money, paise } from '../domain/tax.ts';
import { exportWorkbook } from '../reports/xlsxExport.ts';
import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { components } from '../domain/gstReconciliation.ts';
import { GstAccessError, gstOptions, gstReadRun, gstReview, gstRun, gstStatements, gstUpload, gstOriginal, gstVoucher,
  type GstActor } from '../domain/gstWorkspace.ts';

const previewKey = randomBytes(32);
const previewToken = (data: string[]) => createHmac('sha256', previewKey).update(JSON.stringify(data)).digest('hex');

const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const moneyKeys = { taxable: 'Taxable value', igst: 'IGST', cgst: 'CGST', sgst: 'SGST', cess: 'Cess' };
const query = (values: Record<string, string>) => new URLSearchParams(values).toString();
const fields = (data: Record<string, string>) => Object.entries(data).map(([name, value]) =>
  `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('');

export async function handleGst(req: IncomingMessage, res: ServerResponse, url: URL, actor: GstActor,
  body: () => Promise<string>, actorCanWrite: boolean, page: (code: number, content: string) => void) {
  try {
    const path = url.pathname;
    const form = req.method === 'POST' ? new URLSearchParams(await body()) : url.searchParams;
    const get = (key: string) => form.get(key) ?? '';
    const filters = { supplier: get('supplier'), status: get('status') };
    const runQuery = (id: string) => query({ id, ...filters });
    const scope = { registrationId: get('registrationId'), periodId: get('periodId') };
    const redirect = (location: string) => { res.writeHead(303, { location }); res.end(); };

    if (req.method === 'POST') {
      if (path === '/gst/upload') {
        const raw = get('statement');
        const filename = get('filename') || 'gstr-2b.json';
        const hash = get('digest');
        const proof = (digest: string) => previewToken([actor.userId, scope.registrationId, scope.periodId, filename, digest]);
        if (hash && get('proof') !== proof(hash)) throw new Error('Preview the file before confirming');
        if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error('Statement exceeds the 1 MB limit');
        const result = await gstUpload(actor, scope, filename, Buffer.from(raw, 'base64'), hash ?
          { digest: hash, acceptExclusions: get('exclusions') === 'yes' } : undefined);
        if ('id' in result) return redirect('/gst?' + query(scope));
        return page(200, `<h1>GSTR-2B import preview</h1>
          <p>${result.rows.length} valid documents</p>
          <ul>${[...result.errors, ...result.unsupported.map(s => 'Unsupported section ' + s),
            ...result.duplicates.map(s => 'Potential duplicate ' + s)].map(s => `<li>${escape(s)}</li>`).join('')}</ul>
          <table><tr><th>Section and row</th><th>Supplier</th><th>Document</th><th>Date</th>${components.map(k => `<th>${k}</th>`).join('')}</tr>
          ${result.rows.slice(0, 100).map(row => `<tr><td>${escape(row.id)}</td><td>${escape(row.gstin)}</td><td>${escape(row.number)}</td><td>${escape(row.date)}</td>${components.map(k => `<td>${escape(row[k])}</td>`).join('')}</tr>`).join('')}</table>
          ${result.rows.length > 100 ? '<p>Showing the first 100 documents.</p>' : ''}
          <form method="post" action="/gst/upload">
          ${fields({ ...scope, filename, statement: raw, digest: result.digest, proof: proof(result.digest) })}
          ${result.errors.length || result.unsupported.length ? '<label><input type="checkbox" name="exclusions" value="yes" required> Import with the listed exclusions</label>' : ''}
          <button>Confirm import</button></form>`);
      }
      if (path === '/gst/run') return redirect('/gst/run?' + query({ id: await gstRun(actor, get('statementId')) }));
      if (path === '/gst/review') {
        await gstReview(actor, get('id'), get('index') ? Number(get('index')) : -1, get('action'), get('comment'));
        return redirect('/gst/run?' + runQuery(get('id')) + '#result-' + get('index'));
      }
    }

    if (req.method === 'GET' && path === '/gst/original') {
      const file = await gstOriginal(actor, get('id'));
      res.writeHead(200, { 'content-type': 'application/octet-stream',
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.filename),
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(file.original);
      return;
    }
    if (req.method === 'GET' && path === '/gst/voucher') {
      const voucher = await gstVoucher(actor, get('id'), get('voucherId'));
      return page(200, `<p class="page-crumb"><a href="/gst">GST</a> / <a href="/gst/run?${runQuery(get('id'))}">Reconciliation</a></p>
        <div class="page-head"><div><h1>Purchase voucher ${escape(voucher.voucher_number)}</h1>
        <p>${escape(voucher.supplier_legal_name)} · Bill ${escape(voucher.bill_number)}</p></div>
        <span class="badge ${voucher.status === 'posted' ? 'good' : ''}">${escape(voucher.status)}</span></div>
        <section class="panel"><h2>Voucher details</h2><dl class="voucher-facts">${Object.entries(voucher).map(([key, value]) =>
          `<div><dt>${escape(key.replaceAll('_', ' '))}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></section>
        <p><a class="button" href="/gst/run?${runQuery(get('id'))}">Back to reconciliation</a></p>`);
    }
    if (req.method === 'GET' && (path === '/gst/run' || path === '/gst/export')) {
      const id = get('id');
      const run = await gstReadRun(actor, id);
      const latest = new Map(run.events.map(event => [event.result_index, event]));
      const items = run.results.map((row, index) => ({ row, index, event: latest.get(index) }));
      const reviewStatus = (event: typeof items[number]['event']) =>
        event?.action === 'resolve' ? 'Manually resolved' : event ? 'Reopened' : 'Pending';
      if (path === '/gst/export') {
        const csvCell = (value: unknown) => {
          let cell = String(value ?? '');
          if (/^\s*[=+@-]/.test(cell) && !/^-?\d+(\.\d+)?$/.test(cell)) cell = "'" + cell;
          return '"' + cell.replaceAll('"', '""') + '"';
        };
        const rows = [
          ['Company ID', 'GSTIN', 'Period', 'Statement ID', 'Run timestamp', 'Supplier GSTIN', 'Books voucher ID',
            'Statement row', 'Document type', 'Books number', 'Statement number', 'Status', ...components,
            'Review status', 'Review comment'],
          ...items.map(({row, event}) => [actor.clientId, run.gstin, run.period, run.statementId,
            run.createdAt.toISOString(), row.book?.gstin ?? row.statement?.gstin, row.book?.id, row.statement?.id,
            row.book?.type ?? row.statement?.type, row.book?.number, row.statement?.number, row.status,
            ...components.map(key => row.differences[key]), row.status === 'Fully matched' ? '' : reviewStatus(event), event?.comment]),
        ];
        if (get('format') === 'xlsx') {
          res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'content-disposition': 'attachment; filename="gst-reconciliation.xlsx"', 'cache-control': 'no-store' });
          res.end(exportWorkbook(rows));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="gst-reconciliation.csv"', 'x-content-type-options': 'nosniff',
          'cache-control': 'no-store' });
        res.end(rows.map(row => row.map(csvCell).join(',')).join('\r\n'));
        return;
      }
      const visible = items.filter(({ row, event }) =>
        (!get('supplier') || (row.book?.gstin ?? row.statement?.gstin) === get('supplier').trim().toUpperCase()) &&
        (!get('status') || (event?.action === 'resolve' ? 'Manually resolved' : row.status) === get('status')));
      const statuses = [...new Set(items.map(({row, event}) => event?.action === 'resolve' ? 'Manually resolved' : row.status))];
      const summary = items.filter(({ row, event }) => row.status !== 'Fully matched' && event?.action !== 'resolve').length;
      const totals = components.map(key => money(items.reduce((sum, { row }) => sum + paise(row.differences[key]), 0n)));
      const metric = (label: string, value: number) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`;
      return page(200, `<p class="page-crumb"><a href="/gst">GST</a> / Reconciliation</p>
        <div class="page-head"><div><h1>GSTR-2B reconciliation</h1>
        <p>${escape(run.gstin)} · ${escape(run.period)} · ${escape(run.filename)}</p></div>
        <div class="row-actions"><a class="button" href="/gst/export?${query({ id })}">Download CSV</a>
          <a class="button" href="/gst/export?${query({ id, format: 'xlsx' })}">Download XLSX</a></div></div>
        ${run.stale ? '<p class="msg warn" role="status">Posted purchases changed after this run. Reconcile again to refresh the results.</p>' : ''}
        <div class="metrics">
          ${metric('Books documents', items.filter(({row}) => row.book).length)}
          ${metric('Statement documents', items.filter(({row}) => row.statement).length)}
          ${metric('Open discrepancies', summary)}
        </div>
        <section class="panel"><h2>Net differences</h2><p class="sub">Statement minus books · INR</p>
          <div class="table-wrap"><table><tr>${components.map(k => `<th class="num">${moneyKeys[k]}</th>`).join('')}</tr>
          <tr>${totals.map(value => `<td class="num">${escape(value)}</td>`).join('')}</tr></table></div>
          <p><a href="/gst/original?${query({ id: run.statementId })}">Download original statement</a></p>
          <small class="muted">Statement version <code>${escape(run.statementId)}</code></small>
        </section>
        <div class="page-head"><div><h2>Review results</h2>
          <p>${items.filter(({row}) => row.status === 'Fully matched').length} fully matched · ${visible.length} shown</p></div></div>
        <form method="get" class="toolbar" action="/gst/run">${fields({id})}
          <label>Supplier GSTIN <input name="supplier" value="${escape(get('supplier'))}"></label>
          <label>Status <select name="status"><option value="">All</option>${statuses.map(s =>
            `<option ${s === get('status') ? 'selected' : ''}>${escape(s)}</option>`).join('')}</select></label>
          <button class="primary">Filter</button>${get('supplier') || get('status') ? `<a class="button" href="/gst/run?${query({id})}">Clear filters</a>` : ''}
        </form>
        ${visible.length ? '' : `<p class="panel" role="status">${items.length ? 'No results match these filters.' : 'This run has no reconciliation results.'}</p>`}
        ${visible.map(({row, index, event}) => `<details class="review-row" id="result-${index}">
          <summary><strong>${escape(row.book?.number ?? row.statement?.number)}</strong>
          <span class="muted">${escape(row.book?.gstin ?? row.statement?.gstin)}</span>
          <span class="badge ${row.status === 'Fully matched' ? 'good' : 'warn'}">${escape(row.status)}</span>${event ? ` <span class="badge">${reviewStatus(event)}</span>` : ''}</summary>
          <div class="review-body">
          <p>${row.book ? `<a href="/gst/voucher?${query({ id, voucherId: row.book.id, ...filters })}">Open voucher</a> · ` : ''}Statement row <code>${escape(row.statement?.id ?? '—')}</code></p>
          <div class="table-wrap"><table><tr><th>Field</th><th class="num">Books</th><th class="num">Statement</th><th class="num">Difference</th></tr>
          <tr><th>Document</th><td class="num">${escape(row.book?.number)} ${escape(row.book?.date)}</td><td class="num">${escape(row.statement?.number)} ${escape(row.statement?.date)}</td><td></td></tr>
          ${components.map(k => `<tr><th>${moneyKeys[k]}</th><td class="num">${escape(row.book?.[k] ?? '—')}</td><td class="num">${escape(row.statement?.[k] ?? '—')}</td><td class="num">${escape(row.differences[k])}</td></tr>`).join('')}</table></div>
          ${row.candidates.length ? '<p>Candidates: ' + escape(row.candidates.join(', ')) + '</p>' : ''}
          ${run.events.some(e => e.result_index === index) ? '<h2>Review history</h2>' : ''}
          ${run.events.filter(e => e.result_index === index).map(e => `<p><strong>${e.action === 'resolve' ? 'Resolved' : 'Reopened'}</strong> · ${escape(e.created_at.toISOString())} · ${escape(e.comment)}<br><small class="muted">${escape(e.user_id)}</small></p>`).join('')}
          ${row.status === 'Fully matched' || !actorCanWrite ? '' : `<form class="toolbar" method="post" action="/gst/review">
          ${fields({id, index: String(index), action: event?.action === 'resolve' ? 'reopen' : 'resolve', ...filters})}
          <label>Review comment <input name="comment" maxlength="2000" required></label>
          <button class="primary">${event?.action === 'resolve' ? 'Reopen' : 'Resolve'}</button></form>`}
          </div></details>`).join('')}
        <script>
        function showFocusedResult() {
          const id = location.hash.slice(1);
          const details = id.startsWith('result-') && document.getElementById(id);
          if (details instanceof HTMLDetailsElement) details.open = true;
        }
        showFocusedResult();
        </script>`);
    }

    if (req.method === 'GET' && path === '/gst') {
      const options = await gstOptions(actor);
      const versions = scope.registrationId && scope.periodId ? await gstStatements(actor, scope) : [];
      const selector = (name: keyof typeof scope, label: string, rows: Array<{id: string}>, caption: string) =>
        `<label>${label} <select name="${name}" required><option value="">Select</option>${rows.map(row =>
          `<option value="${escape(row.id)}" ${row.id === scope[name] ? 'selected' : ''}>${escape((row as unknown as Record<string,string>)[caption])}</option>`).join('')}</select></label>`;
      return page(200, `<h1>GST workspace</h1><p>GSTR-2B · Local preview</p>
        <form method="get" class="toolbar">${selector('registrationId','GST registration', options.registrations, 'gstin')}
        ${selector('periodId','Accounting period', options.periods, 'period')}<button class="primary">Open period</button></form>
        ${scope.registrationId && scope.periodId ? `${actorCanWrite ? `<section class="panel"><h2>Import statement</h2>
        <form method="post" action="/gst/upload">${fields(scope)}
        <label>Portal JSON or tabular XLSX file <input type="file" id="gst-upload" accept=".json,.xlsx" required></label>
        <input type="hidden" name="filename"><input type="hidden" name="statement"><button disabled>Preview</button>
        </form><script>
        const fileInput = document.getElementById('gst-upload');
        fileInput.addEventListener('change', async () => {
          const form = fileInput.form;
          const button = form.querySelector('button');
          button.disabled = true;
          const file = fileInput.files[0];
          if (!file) return;
          if (file.size > 750 * 1024) { alert('Choose a statement file of 750 KB or less'); return; }
          form.elements.filename.value = file.name;
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (const byte of bytes) binary += String.fromCharCode(byte);
          form.elements.statement.value = btoa(binary);
          if (file !== fileInput.files[0]) return;
          button.disabled = false;
        });
        </script></section>` : ''}
        <section class="panel"><h2>Statement versions</h2>${versions.length ? '' : '<p>No statements imported for this period.</p>'}${versions.map(v => `<form method="post" action="/gst/run">${fields({statementId: v.id})}
        <span>${escape(v.filename)} · ${escape(v.created_at.toISOString())} · ${v.row_count} documents · <code>${escape(v.id)}</code></span>
        ${actorCanWrite ? '<button>Reconcile</button>' : ''}</form>`).join('')}</section>` : ''}`);
    }
    page(404, '<h1>GST route unavailable</h1>');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Request failed';
    const expected = error instanceof GstAccessError || !('code' in Object(error));
    page(error instanceof GstAccessError ? 403 : expected ? 400 : 500,
      `<h1>GST request failed</h1><p>${escape(expected ? message : 'Database operation failed')}</p><p><a href="/gst">GST workspace</a></p>`);
  }
}
