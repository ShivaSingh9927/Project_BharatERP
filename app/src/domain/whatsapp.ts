import { createHmac, timingSafeEqual } from 'node:crypto';

export interface WhatsAppConfig {
  phoneId: string; wabaId: string; firmId: string; clientId: string;
  senders: ReadonlySet<string>; appSecret: string; verifyToken: string;
  accessToken: string; apiVersion: string;
}
export function whatsappConfig(env = process.env): WhatsAppConfig {
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error('Missing ' + name);
    return value;
  };
  const phoneId = required('WHATSAPP_PHONE_NUMBER_ID');
  const wabaId = required('WHATSAPP_WABA_ID');
  const firmId = required('WHATSAPP_FIRM_ID'), clientId = required('WHATSAPP_CLIENT_ID');
  const senders = new Set(required('WHATSAPP_ALLOWED_SENDERS').split(',').map(s => s.trim()));
  const apiVersion = required('WHATSAPP_GRAPH_VERSION');
  if (!/^\d+$/.test(phoneId) || !/^\d+$/.test(wabaId) ||
      ![firmId, clientId].every(v => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)) ||
      [...senders].some(s => !/^[1-9]\d{7,14}$/.test(s)) || !/^v\d+\.\d+$/.test(apiVersion))
    throw new Error('Invalid WhatsApp IDs, senders or Graph version');
  return { phoneId, wabaId, firmId, clientId, senders, apiVersion,
    appSecret: required('WHATSAPP_APP_SECRET'), verifyToken: required('WHATSAPP_VERIFY_TOKEN'),
    accessToken: required('WHATSAPP_ACCESS_TOKEN') };
}
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export function validSignature(body: Buffer, signature: string, secret: string): boolean {
  return /^sha256=[a-f0-9]{64}$/.test(signature) &&
    safeEqual(signature, 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'));
}
export interface IncomingWhatsApp {
  id: string; sender: string; type: string; text: string | null;
  mediaId: string | null; filename: string | null; mimeType: string | null;
  sentAt: Date;
}
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const arr = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const str = (v: unknown, max = 4096): string | null =>
  typeof v === 'string' && v.length <= max ? v : null;
export function parseIncoming(payload: unknown, cfg: Pick<WhatsAppConfig, 'phoneId' | 'wabaId' | 'senders'>): IncomingWhatsApp[] {
  const root = obj(payload), result: IncomingWhatsApp[] = [];
  if (root.object !== 'whatsapp_business_account') return result;
  for (const item of arr(root.entry)) {
    const entry = obj(item);
    if (entry.id !== cfg.wabaId) continue;
    for (const changed of arr(entry.changes)) {
      const change = obj(changed), val = obj(change.value);
      if (change.field !== 'messages' || obj(val.metadata).phone_number_id !== cfg.phoneId) continue;
      for (const raw of arr(val.messages)) {
        const msg = obj(raw), id = str(msg.id, 512), sender = str(msg.from, 20), type = str(msg.type, 30);
        const time = str(msg.timestamp, 20);
        if (!id || !sender || !cfg.senders.has(sender) || !type || !time || !/^\d{1,12}$/.test(time)) continue;
        const sentAt = new Date(Number(time) * 1000);
        if (!Number.isFinite(sentAt.getTime()) || sentAt.getTime() > Date.now() + 300000) continue;
        const media = ['document', 'image', 'audio', 'video', 'sticker'].includes(type) ? obj(msg[type]) : {};
        result.push({ id, sender, type, sentAt, text: str(obj(msg.text).body) ?? str(media.caption),
          mediaId: str(media.id, 128), filename: str(media.filename, 255), mimeType: str(media.mime_type, 128) });
      }
    }
  }
  return result;
}
export function canReply(lastInbound: Date, now = Date.now()): boolean {
  const age = now - lastInbound.getTime();
  return age >= 0 && age < 24 * 60 * 60 * 1000;
}
export async function sendWhatsAppText(cfg: WhatsAppConfig, recipient: string, body: string): Promise<string> {
  if (!cfg.senders.has(recipient) || !body.trim() || body.length > 4096) throw new Error('Invalid recipient or message');
  const res = await fetch('https://graph.facebook.com/' + cfg.apiVersion + '/' + cfg.phoneId + '/messages', {
    method: 'POST', headers: { Authorization: 'Bearer ' + cfg.accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'text', text: { body } }),
    signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  if (!res.ok) throw new Error('WhatsApp API rejected the message (' + res.status + ')');
  const id = str(obj(arr(obj(await res.json()).messages)[0]).id, 512);
  if (!id) throw new Error('WhatsApp API returned no message ID; check provider before retrying');
  return id;
}
