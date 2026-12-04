const API_BASE = 'http://localhost:4000/api';
const MIN_SECONDS = 20;
const CHUNK_SECONDS = 30;
const sessions = new Map();
const ALARM = 'study-agent-heartbeat';

async function sendEvent(payload) {
  try {
    const r = await fetch(`${API_BASE}/events`, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify(payload)
    });
    if (!r.ok) console.debug('Study Agent API error', r.status, await r.text());
  } catch (e) { console.debug('Study Agent API unavailable', e.message); }
}
function isUseful(url) { return !!url && /^https?:/.test(url) && !/localhost|chrome-extension/.test(url); }
async function getContext(tabId) {
  try { return await chrome.tabs.sendMessage(tabId, {type:'collect_context'}); }
  catch { return {}; }
}
async function startTracking(tabId, tab) {
  if (!tab?.url || !isUseful(tab.url)) { sessions.delete(tabId); return; }
  const now = Date.now();
  const prev = sessions.get(tabId);
  if (prev) await flushTab(tabId, false);
  const context = await getContext(tabId);
  sessions.set(tabId, {url:tab.url, title:context.title || tab.title || tab.url, started:now, lastSent:now, context});
}
async function flushTab(tabId, keepOpen = false) {
  const prev = sessions.get(tabId); if (!prev) return;
  const now = Date.now(); const seconds=(now-prev.lastSent)/1000;
  if (seconds < MIN_SECONDS) return;
  const context = await getContext(tabId);
  await sendEvent({
    source:'browser', title:context.title || prev.title, url:prev.url,
    text:context.text || '', headings:context.headings || [], meta:context.meta || [],
    selection:context.selection || '', timestamp:new Date(prev.lastSent).toISOString(),
    durationMinutes:Math.max(1, Math.round(seconds/60)), kind:'page_context'
  });
  if (keepOpen) { prev.lastSent=now; prev.context=context; }
}
chrome.tabs.onActivated.addListener(async ({tabId})=>{try{await startTracking(tabId,await chrome.tabs.get(tabId));}catch{}});
chrome.tabs.onUpdated.addListener(async (tabId,changeInfo,tab)=>{if(changeInfo.status==='complete') await startTracking(tabId,tab);});
chrome.tabs.onRemoved.addListener(async tabId=>{await flushTab(tabId,false);sessions.delete(tabId);});
chrome.alarms.create(ALARM,{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener(async alarm=>{if(alarm.name!==ALARM)return;for(const [tabId] of sessions){try{const tab=await chrome.tabs.get(tabId);if(tab.active)await flushTab(tabId,true);}catch{sessions.delete(tabId);}}});
