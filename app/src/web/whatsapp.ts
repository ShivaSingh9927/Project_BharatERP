import { esc } from './views.ts';
import { canReply, type WhatsAppConfig } from '../domain/whatsapp.ts';
import { readInbox, type WhatsAppActor } from '../domain/whatsappInbox.ts';

export async function renderWhatsApp(cfg: WhatsAppConfig, actor: WhatsAppActor, canWrite: boolean, sent: boolean) {
  const rows = await readInbox(cfg,actor);
  const newest = new Map<string,Date>();
  for (const row of rows) if (row.direction === 'inbound' && !newest.has(row.sender)) newest.set(row.sender,row.sent_at);
  const recipients = [...newest].filter(([sender, date]) => cfg.senders.has(sender) && canReply(date));
  return `<div class="page-head"><div><h1>WhatsApp</h1><p>Company inbox · Latest 100 messages</p></div><a class="button" href="/whatsapp">Refresh</a></div>
    ${sent ? '<p class="msg good">Message accepted by WhatsApp. Delivery is not yet confirmed.</p>' : ''}
    <section class="panel"><h2>Incoming messages &amp; replies</h2>
      ${rows.length ? '<div class="table-wrap"><table><thead><tr><th>Contact</th><th>Direction</th><th>Message</th><th>Time (UTC)</th></tr></thead><tbody>' +
      rows.map(r => '<tr><td>+' + esc(r.sender) + '</td><td>' + esc(r.direction) + '</td><td style="white-space:pre-wrap;overflow-wrap:anywhere;max-width:520px">' +
      esc(r.body ?? r.message_type) + (r.media_id ? '<br><small>Attachment metadata: ' + esc(r.filename ?? r.message_type) + ' (download not available in preview)</small>' : '') +
      '</td><td>' + esc(r.sent_at.toISOString()) + '</td></tr>').join('') + '</tbody></table></div>' : '<p>No messages yet. Send a message from an authorized contact to the connected business number.</p>'}
    </section>
    ${canWrite ? '<section class="panel"><h2>Reply to a contact</h2><p>Text replies are available within 24 hours of an inbound message.</p>' +
      (recipients.length ? '<form method="post" action="/whatsapp/reply"><label>Recipient <select name="recipient">' +
      recipients.map(([s]) => '<option value="' + esc(s) + '">+' + esc(s) + '</option>').join('') +
      '</select></label><p><label for="wa-body">Message</label></p><textarea id="wa-body" name="body" required maxlength="4096"></textarea><button class="primary" type="submit">Send reply</button></form>' :
      '<p>No open reply windows.</p>') + '</section>' : ''}
    <p class="sub">Local preview only. No invoices or ledger entries are automatically created.</p>`;
}
