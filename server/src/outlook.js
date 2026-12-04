import crypto from 'node:crypto';
import { readDb, writeDb, uid } from './store.js';
import { analyze } from './ai.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const TENANT = process.env.MS_TENANT_ID || 'common';
const CLIENT_ID = process.env.MS_CLIENT_ID || '';
const CLIENT_SECRET = process.env.MS_CLIENT_SECRET || '';
const REDIRECT_URI = process.env.MS_REDIRECT_URI || 'http://localhost:4000/api/connectors/outlook/callback';
const SCOPES = ['openid','profile','email','offline_access','User.Read','Mail.Read','Calendars.ReadWrite'];

function requireConfig() {
  if (!CLIENT_ID) throw new Error('MS_CLIENT_ID is not configured');
  if (!CLIENT_SECRET) throw new Error('MS_CLIENT_SECRET is not configured');
}

export function outlookConfig() {
  return { configured: Boolean(CLIENT_ID && CLIENT_SECRET), redirectUri: REDIRECT_URI, scopes: SCOPES };
}

export function createAuthUrl() {
  requireConfig();
  const state = crypto.randomBytes(24).toString('hex');
  const params = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI, response_mode: 'query', scope: SCOPES.join(' '), state });
  return { url: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize?${params.toString()}`, state };
}

export async function exchangeCode(code) {
  requireConfig();
  const body = new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, scope: SCOPES.join(' ') });
  const r = await fetch(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, { method: 'POST', headers: {'content-type':'application/x-www-form-urlencoded'}, body });
  if (!r.ok) throw new Error(`Microsoft token exchange failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function saveTokens(tokens) {
  const db = await readDb();
  db.integration = db.integration || {};
  db.integration.outlook = { ...tokens, savedAt: new Date().toISOString() };
  await writeDb(db);
}

async function getTokens() {
  const db = await readDb();
  return db.integration?.outlook || null;
}

async function refreshIfNeeded(tokens) {
  if (!tokens?.refresh_token) throw new Error('Outlook is not connected');
  // Refresh every time for the MVP. Microsoft tokens are short-lived and this keeps the demo simple.
  const body = new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: tokens.refresh_token, scope: SCOPES.join(' ') });
  const r = await fetch(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body });
  if (!r.ok) throw new Error(`Microsoft token refresh failed: ${r.status} ${await r.text()}`);
  const fresh = await r.json();
  await saveTokens(fresh);
  return fresh;
}

export async function createCalendarEvent({title,start,end,body='',topics=[]}) {
  let tokens = await getTokens();
  if (!tokens) throw new Error('Outlook is not connected');
  tokens = await refreshIfNeeded(tokens);
  const payload = {subject:title, body:{contentType:'Text',content:[body, topics.length?`Topics: ${topics.join(', ')}`:''].filter(Boolean).join('\n')}, start:{dateTime:new Date(start).toISOString(),timeZone:'UTC'}, end:{dateTime:new Date(end).toISOString(),timeZone:'UTC'}};
  const r = await fetch(`${GRAPH}/me/events`, {method:'POST',headers:{Authorization:`Bearer ${tokens.access_token}`,'content-type':'application/json'},body:JSON.stringify(payload)});
  if (r.status===401) { const fresh=await refreshIfNeeded(tokens); return createCalendarEventWithToken(payload,fresh); }
  if (!r.ok) throw new Error(`Graph calendar create failed: ${r.status} ${await r.text()}`);
  return r.json();
}
async function createCalendarEventWithToken(payload,tokens){
  const r=await fetch(`${GRAPH}/me/events`,{method:'POST',headers:{Authorization:`Bearer ${tokens.access_token}`,'content-type':'application/json'},body:JSON.stringify(payload)});
  if(!r.ok) throw new Error(`Graph calendar create failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function graph(path, tokens) {
  const r = await fetch(`${GRAPH}${path}`, {headers:{Authorization:`Bearer ${tokens.access_token}`}});
  if (r.status === 401) {
    const fresh = await refreshIfNeeded(tokens);
    return graph(path, fresh);
  }
  if (!r.ok) throw new Error(`Graph request failed: ${r.status} ${await r.text()}`);
  return r.json();
}

export async function syncOutlook(limit=25) {
  let tokens = await getTokens();
  if (!tokens) throw new Error('Outlook is not connected');
  tokens = await refreshIfNeeded(tokens);
  const data = await graph(`/me/messages?$top=${Math.min(Math.max(limit,1),100)}&$select=id,subject,bodyPreview,receivedDateTime,webLink,hasAttachments`, tokens);
  const db = await readDb();
  const imported = [];
  for (const m of data.value || []) {
    const fingerprint = `outlook:${m.id}`;
    if (db.imported?.some(x=>x.fingerprint===fingerprint)) continue;
    const input = { source:'outlook', title:m.subject || 'Outlook message', text:[m.subject,m.bodyPreview].filter(Boolean).join('\n'), url:m.webLink || '', receivedAt:m.receivedDateTime };
    const analysis = analyze(input);
    const topics = analysis.topics;
    for (const t of topics) if (!db.topics.some(x=>x.name===t)) db.topics.push({id:uid('topic'),name:t,prerequisites:[],mastery:0,lastStudied:null,resourceCount:0});
    const resource = {id:uid('res'), ...input, type:'email', topics, analysis};
    db.resources.push(resource);
    if (analysis.deadlineText) {
      const date = new Date(analysis.deadlineText);
      if (!Number.isNaN(date.getTime())) db.tasks.push({id:uid('task'),title:input.title,deadline:date.toISOString(),estimatedMinutes:60,topics,completed:false,priority:'high',source:'outlook'});
    }
    db.imported = db.imported || [];
    db.imported.push({fingerprint, source:'outlook', importedAt:new Date().toISOString()});
    imported.push(resource);
  }
  await writeDb(db);
  return {count:imported.length, resources:imported};
}

export async function outlookStatus() {
  const tokens = await getTokens();
  return { configured:Boolean(CLIENT_ID && CLIENT_SECRET), connected:Boolean(tokens?.refresh_token), savedAt:tokens?.savedAt || null };
}
