import { withFirm } from '../db/pool.ts';
import { canReply, sendWhatsAppText, type WhatsAppConfig, type IncomingWhatsApp } from './whatsapp.ts';

export interface WhatsAppActor { firmId: string; clientId: string; userId: string }
export async function recordIncoming(cfg: WhatsAppConfig, messages: IncomingWhatsApp[]) {
  return withFirm(cfg.firmId, async c => {
    const scope = await c.query('SELECT id FROM clients WHERE id=$1 AND firm_id=$2', [cfg.clientId,cfg.firmId]);
    if (!scope.rowCount) throw new Error('WhatsApp client not configured');
    for (const m of messages) {
      if (!cfg.senders.has(m.sender)) continue;
      await c.query(`INSERT INTO whatsapp_messages (firm_id,client_id,phone_number_id,provider_id,sender,direction,message_type,body,media_id,filename,mime_type,sent_at)
        VALUES ($1,$2,$3,$4,$5,'inbound',$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
      [cfg.firmId,cfg.clientId,cfg.phoneId,m.id,m.sender,m.type,m.text,m.mediaId,m.filename,m.mimeType,m.sentAt]);
    }
  });
}
export interface InboxRow {
  id: string; sender: string; direction: string; message_type: string; body: string | null;
  media_id: string | null; filename: string | null; sent_at: Date;
}
function authorize(cfg: WhatsAppConfig, actor: WhatsAppActor, write: boolean) {
  if (actor.firmId !== cfg.firmId || actor.clientId !== cfg.clientId) throw new Error('WhatsApp scope unavailable');
  return async (c: import('pg').PoolClient) => {
    const user = await c.query<{role:string}>('SELECT role FROM users WHERE id=$1 AND firm_id=$2 AND (client_id IS NULL OR client_id=$3)',
      [actor.userId,actor.firmId,actor.clientId]);
    if (!(write ? ['ca_partner','ca_staff','owner'] : ['ca_partner','ca_staff','owner','auditor']).includes(user.rows[0]?.role ?? ''))
      throw new Error('WhatsApp access denied');
  };
}
export async function readInbox(cfg: WhatsAppConfig, actor: WhatsAppActor) {
  const check = authorize(cfg,actor,false);
  return withFirm(actor.firmId, async c => {
    await check(c);
    return (await c.query<InboxRow>(`SELECT id,sender,direction,message_type,body,media_id,filename,sent_at
      FROM whatsapp_messages WHERE client_id=$1 AND phone_number_id=$2 ORDER BY sent_at DESC,id LIMIT 100`,
    [actor.clientId,cfg.phoneId])).rows;
  });
}
export async function replyToWhatsApp(cfg: WhatsAppConfig, actor: WhatsAppActor, recipient: string, body: string) {
  const check = authorize(cfg,actor,true);
  await withFirm(actor.firmId, async c => {
    await check(c);
    const r = await c.query<{sent_at:Date}>(`SELECT sent_at FROM whatsapp_messages WHERE client_id=$1 AND phone_number_id=$2 AND sender=$3
      AND direction='inbound' ORDER BY sent_at DESC LIMIT 1`, [actor.clientId,cfg.phoneId,recipient]);
    if (!r.rows[0] || !canReply(r.rows[0].sent_at)) throw new Error('Reply window closed; an approved template is required');
  });
  const providerId = await sendWhatsAppText(cfg,recipient,body);
  await withFirm(actor.firmId, async c => {
    await c.query(`INSERT INTO whatsapp_messages (firm_id,client_id,phone_number_id,provider_id,sender,direction,message_type,body,sent_at,sent_by)
      VALUES ($1,$2,$3,$4,$5,'outbound','text',$6,now(),$7) ON CONFLICT DO NOTHING`,
      [actor.firmId,actor.clientId,cfg.phoneId,providerId,recipient,body,actor.userId]);
  });
}
