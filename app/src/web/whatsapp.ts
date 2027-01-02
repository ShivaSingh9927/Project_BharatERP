import { readFileSync } from 'node:fs';
import { esc } from './views.ts';
import { canReply } from '../domain/whatsapp.ts';
import type { InboxRow } from '../domain/whatsappInbox.ts';

const CSS = readFileSync(new URL('./whatsapp.css', import.meta.url), 'utf8');
type Filter = 'all' | 'reply' | 'files';
export interface WhatsAppViewOptions {
  rows: InboxRow[]; demo: boolean; configured: boolean; canWrite: boolean;
  tab?: string; contact?: string; query?: string; filter?: string;
  sent?: boolean; error?: boolean; allowedSenders?: ReadonlySet<string>;
  configChecks: { label: string; keys: string[]; ready: boolean }[];
  now?: number;
}
const names: Record<string,string> = {
  '15550101001': 'Mehta Traders', '15550101002': 'Aarav Patel',
  '15550101003': 'Kavya & Co.', '15550101004': 'Nexa Services',
};
const time = (d: Date) => new Intl.DateTimeFormat('en-IN', {hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'}).format(d);
const date = (d: Date) => new Intl.DateTimeFormat('en-IN', {day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Kolkata'}).format(d);
const preview = (r: InboxRow) => r.body || (r.filename ? 'Attachment · ' + r.filename : r.media_id ? 'Attachment · ' + r.message_type : r.message_type);
const avatarTone = (sender: string) => /^[0-9]$/.test(sender.slice(-1)) ? sender.slice(-1) : '0';
const initials = (name: string) => name.startsWith('+') ? name.slice(-2) : name.split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase();
export function demoWhatsAppRows(now = Date.now()): InboxRow[] {
  const sample = (id: string, sender: string, minutes: number, direction: string, body: string | null, filename: string | null = null): InboxRow =>
    ({id,sender,direction,message_type:filename?'document':'text',body,media_id:filename?'demo-media-'+id:null,filename,sent_at:new Date(now-minutes*60000)});
  return [
    sample('1','15550101001',8,'inbound','Here is the purchase invoice for December. Please check the GST amount.','Purchase_invoice_Dec.pdf'),
    sample('2','15550101002',32,'inbound','Can you send me the outstanding payment summary?'),
    sample('3','15550101001',46,'outbound','Thanks! Could you share the invoice PDF?'),
    sample('4','15550101003',95,'outbound','We have received your documents. We will review them shortly.'),
    sample('5','15550101003',142,'inbound','Bank statement for last month.','Bank_statement.pdf'),
    sample('6','15550101001',170,'inbound','Hi, I have a new purchase bill to submit.'),
    sample('7','15550101004',1800,'inbound','Please let me know if anything else is needed for the return.'),
  ];
}
export function configChecks(env = process.env) {
  return [
    {label:'Business account',keys:['WHATSAPP_WABA_ID','WHATSAPP_PHONE_NUMBER_ID','WHATSAPP_GRAPH_VERSION']},
    {label:'API authentication',keys:['WHATSAPP_ACCESS_TOKEN','WHATSAPP_APP_SECRET']},
    {label:'Webhook configuration',keys:['WHATSAPP_VERIFY_TOKEN']},
    {label:'Company and permitted contacts',keys:['WHATSAPP_FIRM_ID','WHATSAPP_CLIENT_ID','WHATSAPP_ALLOWED_SENDERS']},
  ].map(g=>({...g,ready:g.keys.every(k=>Boolean(env[k]?.trim()))}));
}
export function renderWhatsApp(o: WhatsAppViewOptions): string {
  const now = o.now ?? Date.now();
  const name = (sender: string) => o.demo ? names[sender] ?? 'Sample contact' : '+'+sender;
  const groups = new Map<string,InboxRow[]>();
  for (const row of [...o.rows].sort((a,b)=>b.sent_at.getTime()-a.sent_at.getTime())) {
    const group = groups.get(row.sender) ?? [];
    group.push(row); groups.set(row.sender,group);
  }
  const threads = [...groups].map(([sender,rows])=>{
    const latest = rows[0]!;
    const inbound = rows.find(r=>r.direction==='inbound');
    const open = Boolean(inbound && canReply(inbound.sent_at,now) && (o.demo || o.allowedSenders?.has(sender)));
    return {sender,rows,latest,open,reply:latest.direction==='inbound' && open,files:rows.filter(r=>r.media_id)};
  });
  const q = (o.query ?? '').trim().slice(0,120);
  const filter: Filter = o.filter === 'reply' || o.filter === 'files' ? o.filter : 'all';
  const visible = threads.filter(t=>(filter==='all'||(filter==='reply'?t.reply:t.files.length>0)) &&
    (!q||[name(t.sender),t.sender,...t.rows.map(preview)].some(s=>s.toLowerCase().includes(q.toLowerCase()))));
  const selected = visible.find(t=>t.sender===o.contact) ?? visible[0];
  const tab = o.tab === 'setup' ? 'setup' : 'inbox';
  const link = (opts:{tab?:string;filter?:Filter;contact?:string;query?:string;demo?:boolean}={})=>{
    const params = new URLSearchParams();
    if (opts.demo ?? o.demo) params.set('mode','demo');
    if (opts.tab === 'setup') params.set('tab','setup');
    if (opts.filter && opts.filter!=='all') params.set('filter',opts.filter);
    if (opts.contact) params.set('contact',opts.contact);
    if (opts.query) params.set('q',opts.query);
    return '/whatsapp'+(params.size?'?'+params.toString():'');
  };
  const tabLink = (target:string,label:string) => '<a class="wa-tab '+(tab===target?'active':'')+'" '+(tab===target?'aria-current="page"':'')+' href="'+esc(link({tab:target}))+'">'+label+'</a>';
  const header = `<style>${CSS}</style><div class="wa-page">
    <div class="wa-heading"><div><div class="wa-title"><span class="wa-mark" aria-hidden="true">✆</span><h1>WhatsApp</h1></div>
      <p>Manage client conversations and incoming documents.</p></div>
      <div class="wa-actions"><span class="wa-status ${o.configured?'ready':'pending'}"><span></span>${o.configured?'Configured locally':'Not connected'}</span>
      <a class="button" href="${esc(link({tab:'setup'}))}">Connection settings</a></div></div>
    <div class="wa-tabs">${tabLink('inbox','Inbox')}${tabLink('setup','Connection setup')}
    <div class="wa-tabs-end">${o.demo?'<span class="wa-mode">Demo data</span>':'<span class="wa-mode live">Live inbox</span>'}
      ${o.configured?'<a href="'+esc(link({demo:!o.demo,tab}))+'">'+(o.demo?'Switch to live':'Try demo')+'</a>':''}</div></div>`;
  if (tab==='setup') return header+`<div class="wa-setup">
    <section class="wa-setup-card"><div class="wa-section-title"><span class="wa-brand-symbol">✆</span><div><h2>Meta WhatsApp Cloud API</h2><p>${o.configured?'Local credentials are configured. Live verification is still required.':'Connect your WhatsApp Business number to BharatERP.'}</p></div></div>
    <div class="wa-progress"><span>Configuration</span><strong>${o.configChecks.filter(c=>c.ready).length} of ${o.configChecks.length} complete</strong></div><div class="wa-progress-track"><span style="width:${o.configChecks.length?o.configChecks.filter(c=>c.ready).length/o.configChecks.length*100:0}%"></span></div>
    ${o.configChecks.map((c,i)=>`<div class="wa-step"><span class="wa-step-number ${c.ready?'complete':''}">${c.ready?'✓':i+1}</span><div><h3>${esc(c.label)}</h3><div class="wa-key-list">${c.keys.map(k=>'<code>'+esc(k)+'</code>').join('')}</div></div><span class="wa-step-status">${c.ready?'Present':'Required'}</span></div>`).join('')}
    <div class="wa-note">Store credentials in the server's local <code>app/.env</code>. This screen never displays or saves secret values. Restart BharatERP after updating them.</div>
    <div class="wa-actions"><a class="button" href="https://developers.facebook.com/apps/" target="_blank" rel="noopener noreferrer">Open Meta for Developers ↗</a><a class="wa-primary" href="${esc(link({tab:'setup'}))}">Refresh configuration</a></div></section>
    <aside class="wa-setup-card wa-setup-side"><h2>Webhook setup</h2><ol><li>Start the separate WhatsApp webhook service.</li><li>Expose only the webhook route through a trusted HTTPS endpoint.</li><li>Subscribe to the <code>messages</code> field in Meta.</li><li>Send a test message from an allowlisted contact and open the inbox.</li></ol>
    <div class="wa-note"><strong>Callback path</strong><br><code>/webhooks/whatsapp</code><br><small>Use your own public HTTPS hostname. Never expose the local ERP review server.</small></div><h2>Available in this preview</h2><ul><li>Incoming text and attachment metadata</li><li>Manual replies in the 24-hour window</li><li>Company-scoped conversations</li></ul><a class="button" href="${esc(link({demo:true}))}">Explore demo inbox</a></aside></div></div>`;
  const awaiting = threads.filter(t=>t.reply).length;
  const files = threads.reduce((n,t)=>n+t.files.length,0);
  const banner = o.demo ? '<div class="wa-banner"><span class="wa-info" aria-hidden="true">i</span><div><strong>Demo inbox</strong><span> Explore sample conversations without connecting Meta. Demo replies are not sent or saved.</span></div><a href="'+esc(link({tab:'setup'}))+'">Set up connection →</a></div>' :
    o.error ? '<div class="wa-banner warn"><span class="wa-info">!</span><div>Could not load this company’s inbox. Check credentials, company mapping and migrations.</div><a href="'+esc(link({demo:true}))+'">Explore demo</a></div>' : '';
  const success = o.sent&&!o.demo ? '<div class="wa-banner" role="status">Message accepted by WhatsApp; delivery is not confirmed.</div>' : '';
  const metrics = `<div class="wa-metrics"><div><span>Conversations</span><strong>${threads.length}</strong><small>Latest 100 messages</small></div><div><span>Awaiting reply</span><strong>${awaiting}</strong><small>Open reply windows</small></div><div><span>Attachments</span><strong>${files}</strong><small>Received metadata</small></div><div><span>Reply window open</span><strong>${threads.filter(t=>t.open).length}</strong><small>Eligible conversations</small></div></div>`;
  const list = `<section class="wa-list" aria-label="Conversation list"><div class="wa-list-top"><div class="wa-list-title"><h2>Conversations</h2><span>${visible.length}</span><a href="${esc(link({filter,query:q,contact:selected?.sender}))}" aria-label="Refresh inbox">↻</a></div>
    <form class="wa-search" method="get" action="/whatsapp">${o.demo?'<input type="hidden" name="mode" value="demo">':''}<input type="hidden" name="filter" value="${filter}"><input type="search" name="q" value="${esc(q)}" placeholder="Search conversations" aria-label="Search conversations"><button type="submit" aria-label="Search">⌕</button></form>
    <div class="wa-filters">${([['all','All'],['reply','Needs reply'],['files','Documents']] as const).map(([f,l])=>'<a class="'+(filter===f?'active':'')+'" '+(filter===f?'aria-current="true"':'')+' href="'+esc(link({filter:f,query:q}))+'">'+l+'</a>').join('')}</div></div>
    <div class="wa-threads">${visible.length?visible.map(t=>`<a class="wa-thread ${t===selected?'selected':''}" ${t===selected?'aria-current="true"':''} href="${esc(link({filter,query:q,contact:t.sender}))}"><span class="wa-avatar av-${avatarTone(t.sender)}">${esc(initials(name(t.sender)))}</span><div class="wa-thread-copy"><div class="wa-thread-head"><strong>${esc(name(t.sender))}</strong><small>${esc(time(t.latest.sent_at))}</small></div><div class="wa-thread-sub"><span>${t.latest.direction==='outbound'?'You: ':''}${esc(preview(t.latest))}</span>${t.reply?'<i title="Needs reply" aria-label="Needs reply"></i>':''}</div></div></a>`).join(''):'<p class="wa-empty-list">'+(q||filter!=='all'?'No matching conversations.':'No conversations yet.')+'</p>'}</div></section>`;
  if (!selected) return header+banner+success+metrics+`<div class="wa-workspace wa-empty-workspace">${list}<section class="wa-empty-chat"><span class="wa-empty-icon">✉</span><h2>${threads.length?'No matching conversation':'No messages yet'}</h2><p>${threads.length?'Change the search or filters to view a conversation.':'When an authorized contact sends a message, it will appear here.'}</p><a class="button" href="${esc(link({tab:threads.length?'inbox':'setup'}))}">${threads.length?'Clear filters':'Connection setup'}</a></section></div></div>`;
  const t = selected;
  const chronological = [...t.rows].reverse();
  let lastDate = '';
  const bubbles = chronological.map(r=>{
    const stamp = date(r.sent_at);
    const divider = stamp!==lastDate?'<div class="wa-day"><span>'+esc(stamp)+'</span></div>':'';
    lastDate=stamp;
    const attachment = r.media_id?'<div class="wa-attachment"><span class="wa-file-icon">▤</span><div><strong>'+esc(r.filename??r.message_type)+'</strong><small>Attachment metadata</small></div></div>':'';
    return divider+`<div class="wa-bubble-row ${r.direction==='outbound'?'outbound':'inbound'}"><div class="wa-bubble">${attachment}${r.body?'<p>'+esc(r.body)+'</p>':!attachment?'<p>'+esc(r.message_type)+'</p>':''}<div class="wa-message-time">${esc(time(r.sent_at))}${r.direction==='outbound'?'<span> · '+(o.demo?'Sample':'Accepted')+'</span>':''}</div></div></div>`;
  }).join('');
  const replyEnabled = o.canWrite && t.open && !o.error;
  const composer = replyEnabled ? `<div class="wa-compose"><div class="wa-quick"><button type="button" data-quick="Thanks for sharing. We will review the document and get back to you.">Acknowledge document</button><button type="button" data-quick="Could you please share the missing invoice or statement?">Request document</button></div>
    <form method="post" action="${o.demo?'/whatsapp/demo-reply':'/whatsapp/reply'}" id="wa-reply" data-demo="${o.demo?'1':'0'}"><input type="hidden" name="recipient" value="${esc(t.sender)}"><label class="wa-sr" for="wa-body">Message to ${esc(name(t.sender))}</label><textarea name="body" id="wa-body" placeholder="Type a message…" maxlength="4096" required rows="2"></textarea>
    <div class="wa-compose-footer"><small id="wa-count">0 / 4096</small><button class="wa-primary" type="submit">${o.demo?'Preview reply':'Send reply'} <span aria-hidden="true">➤</span></button></div></form><div id="wa-demo-feedback" class="wa-demo-feedback" role="status"></div></div>` :
    '<div class="wa-locked"><strong>'+(!o.canWrite?'Read-only access':'Reply unavailable')+'</strong><p>'+(!o.canWrite?'Your role cannot send messages.':'The 24-hour window is closed or this contact is not permitted. Approved template sending is not implemented yet.')+'</p></div>';
  const chat = `<section class="wa-chat" aria-label="Selected conversation"><header class="wa-chat-head"><span class="wa-avatar av-${avatarTone(t.sender)}">${esc(initials(name(t.sender)))}</span><div><h2>${esc(name(t.sender))}</h2><p>${o.demo?'Sample client':esc('+'+t.sender)}</p></div><span class="wa-window ${t.open?'open':''}">${t.open?'Reply window open':'Reply window closed'}</span></header><div class="wa-message-area" id="wa-messages">${bubbles}</div>${composer}</section>`;
  const details = `<aside class="wa-details"><div class="wa-detail-header"><h2>Contact details</h2></div><div class="wa-contact"><span class="wa-avatar big av-${avatarTone(t.sender)}">${esc(initials(name(t.sender)))}</span><h3>${esc(name(t.sender))}</h3><small>${o.demo?'Illustrative contact':esc('+'+t.sender)}</small></div>
    <dl class="wa-contact-facts"><dt>Reply status</dt><dd>${t.reply?'Awaiting reply':t.open?'Up to date':'Window closed'}</dd><dt>Messages shown</dt><dd>${t.rows.length}</dd></dl>
    <div class="wa-detail-files"><h3>Attachments <span>${t.files.length}</span></h3>${t.files.length?t.files.map(r=>'<div class="wa-detail-file"><span class="wa-file-icon">▤</span><div><strong>'+esc(r.filename??r.message_type)+'</strong><small>'+esc(date(r.sent_at))+' · Metadata only</small></div></div>').join(''):'<p>No attachments received.</p>'}<p class="wa-note-small">File download and invoice extraction are not enabled yet.</p></div></aside>`;
  return header+banner+success+metrics+`<div class="wa-workspace">${list}${chat}${details}</div></div>
  <script>(function(){
    const area=document.getElementById('wa-messages'), body=document.getElementById('wa-body'), form=document.getElementById('wa-reply'), count=document.getElementById('wa-count');
    if(area) area.scrollTop=area.scrollHeight;
    if(!body||!form||!count)return;
    const refresh=()=>count.textContent=body.value.length+' / 4096';
    body.addEventListener('input',refresh);
    document.querySelectorAll('[data-quick]').forEach(b=>b.addEventListener('click',()=>{body.value=b.dataset.quick||'';refresh();body.focus()}));
    form.addEventListener('submit',e=>{
      if(!body.value.trim()){e.preventDefault();body.focus();return}
      if(form.dataset.demo==='1'){e.preventDefault();const row=document.createElement('div');row.className='wa-bubble-row outbound';const bubble=document.createElement('div');bubble.className='wa-bubble';const p=document.createElement('p');p.textContent=body.value;const stamp=document.createElement('div');stamp.className='wa-message-time';stamp.textContent='Demo preview · Not sent';bubble.append(p,stamp);row.append(bubble);area.append(row);area.scrollTop=area.scrollHeight;body.value='';refresh();document.getElementById('wa-demo-feedback').textContent='Preview added. No message was sent.';body.focus()}
      else {const send=form.querySelector('button[type=submit]');if(send){send.disabled=true;send.textContent='Sending…'}}
    });
  })();</script>`;
}
