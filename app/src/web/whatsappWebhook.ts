import { createServer } from 'node:http';
import { parseIncoming, validSignature, safeEqual, whatsappConfig } from '../domain/whatsapp.ts';
import { recordIncoming } from '../domain/whatsappInbox.ts';

const cfg = whatsappConfig();
const port = Number(process.env.WHATSAPP_WEBHOOK_PORT ?? 4322);
createServer(async (req,res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const end = (status: number, body = '') => { res.writeHead(status, {'content-type':'text/plain','cache-control':'no-store'}); res.end(body); };
  if (url.pathname !== '/webhooks/whatsapp') return end(404);
  if (req.method === 'GET') {
    const token = url.searchParams.get('hub.verify_token') ?? '';
    const challenge = url.searchParams.get('hub.challenge');
    return url.searchParams.get('hub.mode') === 'subscribe' && safeEqual(token,cfg.verifyToken) && challenge
      ? end(200,challenge) : end(403);
  }
  if (req.method !== 'POST') return end(405);
  try {
    const chunks: Buffer[] = [];
    let count = 0;
    for await (const chunk of req) {
      count += chunk.length;
      if (count > 1024 * 1024) return end(413);
      chunks.push(Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks);
    const sig = req.headers['x-hub-signature-256'];
    if (typeof sig !== 'string' || !validSignature(raw,sig,cfg.appSecret)) return end(403);
    let payload: unknown;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { return end(400); }
    const messages = parseIncoming(payload,cfg);
    if (messages.length) await recordIncoming(cfg,messages);
    return end(200,'OK');
  } catch {
    // Do not log tokens, payloads or phone numbers. Non-2xx allows provider retry.
    console.error('WhatsApp webhook processing failed');
    return end(503);
  }
}).listen(port,'127.0.0.1',() => console.log('WhatsApp webhook listening on loopback port ' + port));
