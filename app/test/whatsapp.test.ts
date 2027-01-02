import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { parseIncoming, validSignature, canReply } from '../src/domain/whatsapp.ts';
const cfg = { phoneId:'123', wabaId:'456', senders:new Set(['919999999999']) };
const message = {id:'wamid.demo',from:'919999999999',type:'text',timestamp:String(Math.floor(Date.now()/1000)),text:{body:'Invoice please'}};
const webhook = (messages: unknown[], phoneId='123', wabaId='456') => ({
  object:'whatsapp_business_account',entry:[{id:wabaId,changes:[{field:'messages',value:{metadata:{phone_number_id:phoneId},messages}}]}]
});
it('checks the exact raw body signature', () => {
  const body=Buffer.from('{"hello":1}');
  const sig='sha256='+createHmac('sha256','secret').update(body).digest('hex');
  expect(validSignature(body,sig,'secret')).toBe(true);
  expect(validSignature(Buffer.from('{"hello":2}'),sig,'secret')).toBe(false);
  expect(validSignature(body,'sha256=bad','secret')).toBe(false);
});
it('isolates phone, business and sender', () => {
  expect(parseIncoming(webhook([message]),cfg)).toMatchObject([{id:message.id,text:'Invoice please'}]);
  expect(parseIncoming(webhook([message],'999'),cfg)).toEqual([]);
  expect(parseIncoming(webhook([message],'123','999'),cfg)).toEqual([]);
  expect(parseIncoming(webhook([{...message,from:'918888888888'}]),cfg)).toEqual([]);
});
it('captures document metadata without interpreting the contents', () => {
  expect(parseIncoming(webhook([{...message,type:'document',text:undefined,document:{id:'1234',filename:'bill.pdf',mime_type:'application/pdf'}}]),cfg))
    .toMatchObject([{mediaId:'1234',filename:'bill.pdf',mimeType:'application/pdf'}]);
});
it('enforces a bounded customer service window', () => {
  const now=Date.now();
  expect(canReply(new Date(now-1000),now)).toBe(true);
  expect(canReply(new Date(now-86400000),now)).toBe(false);
  expect(canReply(new Date(now+1000),now)).toBe(false);
});
