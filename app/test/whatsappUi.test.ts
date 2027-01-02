import { expect, it } from 'vitest';
import { configChecks, demoWhatsAppRows, renderWhatsApp } from '../src/web/whatsapp.ts';
const now = Date.UTC(2026,11,20,12);
const defaults = {rows:demoWhatsAppRows(now),demo:true,configured:false,canWrite:true,configChecks:configChecks({}),now};
it('shows synthetic data and never posts demo replies to the live endpoint', () => {
  const page = renderWhatsApp(defaults);
  expect(page).toContain('Demo data');
  expect(page).toContain('Mehta Traders');
  expect(page).toContain('action="/whatsapp/demo-reply"');
  expect(page).not.toContain('action="/whatsapp/reply"');
});
it('filters contacts by search and attachment presence', () => {
  const files = renderWhatsApp({...defaults,filter:'files'});
  expect(files).toContain('Mehta Traders');
  expect(files).not.toContain('Aarav Patel');
  const search = renderWhatsApp({...defaults,query:'Nexa'});
  expect(search).toContain('Reply unavailable');
  expect(search).not.toContain('id="wa-reply"');
  expect(renderWhatsApp({...defaults,query:'no matches'})).toContain('No matching conversation');
});
it('keeps configuration values out of HTML and distinguishes the empty live inbox', () => {
  const page = renderWhatsApp({...defaults,tab:'setup',configChecks:configChecks({WHATSAPP_ACCESS_TOKEN:'secret-value'})});
  expect(page).toContain('WHATSAPP_ACCESS_TOKEN');
  expect(page).not.toContain('secret-value');
  expect(renderWhatsApp({...defaults,rows:[],demo:false,configured:true})).toContain('No messages yet');
});
it('keeps live authorization separate and escapes incoming content', () => {
  const rows = [{...defaults.rows[0]!,sender:'919999999999',body:'<script>alert(1)</script>'}];
  const page = renderWhatsApp({...defaults,rows,demo:false,configured:true,allowedSenders:new Set(['919999999999'])});
  expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(page).toContain('action="/whatsapp/reply"');
  expect(renderWhatsApp({...defaults,rows,demo:false,configured:true,canWrite:false})).not.toContain('id="wa-reply"');
});
