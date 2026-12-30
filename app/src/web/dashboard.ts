import { gstDashboardQueue, type GstActor } from '../domain/gstWorkspace.ts';
import { withFirm } from '../db/pool.ts';
import { paise } from '../domain/tax.ts';
import { esc, inr } from './views.ts';

interface DashboardScope extends GstActor { clientName: string }
interface Month { label: string; amount: string }
const currency = (value: string) => '₹' + inr(value);

export async function renderDashboard(scope: DashboardScope, requestedYear: string, accountCount: number, gstVisible: boolean) {
  const data = await withFirm(scope.firmId, async c => {
    const years = (await c.query<{ label: string }>(
      'SELECT label FROM fiscal_years WHERE client_id = $1 ORDER BY start_date DESC', [scope.clientId])).rows;
    const year = years.find(item => item.label === requestedYear) ?? years[0];
    if (!year) return { years, year, months: [], totals: undefined };
    const [metrics, months] = await Promise.all([
      c.query<{ purchases: string; sales: string; review: string }>(`
        SELECT COALESCE(sum(b.grand_total),0)::text AS purchases,
               COALESCE(sum(s.grand_total),0)::text AS sales,
               count(*) FILTER (WHERE b.approval_status = 'pending_review')::text AS review
          FROM vouchers v
          JOIN fiscal_years f ON f.id = v.fiscal_year_id
          LEFT JOIN purchase_bills b ON b.voucher_id = v.id
          LEFT JOIN sales_invoices s ON s.voucher_id = v.id
         WHERE v.client_id=$1 AND f.label=$2 AND v.status='posted' AND v.reverses_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM vouchers rev WHERE rev.reverses_id=v.id AND rev.status='posted')`,
        [scope.clientId, year.label]),
      c.query<Month>(`
        SELECT p.label, COALESCE(sum(b.grand_total),0)::text AS amount
          FROM accounting_periods p JOIN fiscal_years f ON f.id=p.fiscal_year_id
          LEFT JOIN vouchers v ON v.client_id=p.client_id AND v.fiscal_year_id=f.id
            AND v.posting_date BETWEEN p.start_date AND p.end_date AND v.status='posted'
            AND v.reverses_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM vouchers rev WHERE rev.reverses_id=v.id AND rev.status='posted')
          LEFT JOIN purchase_bills b ON b.voucher_id=v.id
         WHERE p.client_id=$1 AND f.label=$2
         GROUP BY p.label,p.start_date ORDER BY p.start_date`, [scope.clientId, year.label]),
    ]);
    return { years, year, months: months.rows, totals: metrics.rows[0] };
  });

  const queue = gstVisible && data.year ? await gstDashboardQueue(scope, data.year.label) : [];
  const fy = data.year ? 'FY ' + data.year.label : 'No financial year';
  const peak = data.months.reduce((max, row) => {
    const amount = paise(row.amount);
    return amount > max ? amount : max;
  }, 0n);
  const hasPurchases = data.months.some(row => paise(row.amount) !== 0n);
  return `<div class="page-head"><div><h1>Finance overview</h1><p>Posted activity for ${esc(fy)}</p></div>
    ${data.years.length ? `<form method="get" class="row-actions">
      <label>Financial year <select name="fy">${data.years.map(year => `<option ${year === data.year ? 'selected' : ''}>${esc(year.label)}</option>`).join('')}</select></label>
      <button>Apply</button></form>` : ''}</div>
    ${requestedYear && data.year?.label !== requestedYear ? '<p class="msg warn" role="status">That financial year is unavailable. Showing the latest available year.</p>' : ''}
    <section class="hero"><div><h2>${esc(scope.clientName)}</h2><p>${esc(fy)} · Indian rupee (INR)</p></div>
      <a class="button" href="${gstVisible ? '/gst' : '/import'}">${gstVisible ? 'Open GST workspace' : 'Import bank statement'}</a>
    </section>
    ${data.totals ? `<div class="metrics">
      <div class="metric"><span>Posted sales</span><strong>${currency(data.totals.sales)}</strong><span>${esc(fy)} · Invoice totals</span></div>
      <div class="metric"><span>Posted purchases</span><strong>${currency(data.totals.purchases)}</strong><span>${esc(fy)} · Bill totals</span></div>
      <div class="metric"><span>Bank accounts</span><strong>${accountCount}</strong><a href="/accounts">View accounts</a></div>
    </div>` : ''}
    <div class="dashboard-grid">
      <section class="panel"><h2>Monthly purchases</h2><p class="sub">Posted bill totals in INR · ${esc(fy)}</p>
      ${hasPurchases ? `<div class="trend">${data.months.map(row => {
        const value = paise(row.amount);
        const ratio = peak > 0n && value > 0n ? Number(value * 10000n / peak) : 0;
        return `<div class="trend-row"><span>${esc(row.label)}</span><meter aria-hidden="true" min="0" max="10000" value="${ratio}"></meter><span class="num">${currency(row.amount)}</span></div>`;
      }).join('')}</div>` : '<p class="empty">No posted purchases in this financial year.</p>'}</section>
      <section class="panel"><h2>Needs attention</h2>
        <p><span class="badge ${Number(data.totals?.review) > 0 ? 'warn' : 'good'}">${data.totals?.review ?? 0} purchase bills pending review</span></p>
        ${accountCount ? '<p><a href="/reconcile">Review bank reconciliation</a></p>' : '<p class="sub">Bank reconciliation starts once a bank account is available.</p><a href="/accounts">View bank accounts</a>'}
      </section>
    </div>
    <section class="panel"><h2>Work queue</h2>
      ${gstVisible ? queue.length ? `<div class="table-wrap"><table><thead><tr>
        <th>GST statement</th><th>Period</th><th>Review status</th></tr></thead><tbody>
        ${queue.map(row => `<tr><td><a href="/gst/run?id=${encodeURIComponent(row.id)}">${esc(row.filename)}</a>
        <br><small class="muted">${esc(row.gstin)}</small></td><td>${esc(row.period)}</td>
        <td><span class="badge ${row.open_count ? 'warn' : 'good'}">${row.open_count ? row.open_count + ' open' : 'Review complete'}</span></td></tr>`).join('')}
        </tbody></table></div>` : '<p>No GST reconciliations for this financial year.</p><a class="button" href="/gst">Open GST workspace</a>' :
      accountCount ? '<p>Open the bank reconciliation queue to review statement matches.</p><a class="button" href="/reconcile">Open reconciliation</a>' :
      '<p>No bank reconciliation queue is available yet.</p><a class="button" href="/accounts">View accounts</a>'}
    </section>`;
}
