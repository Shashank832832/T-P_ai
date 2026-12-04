import React,{useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {BookOpen,Clock3,Brain,CalendarDays,Activity,Plus,RefreshCw,Mail,Camera,MessageCircle,CheckCircle2,Upload,Settings2,Target,Play,Pause,SkipForward,ChevronRight,ChevronDown,Bug,Archive,Tag,GraduationCap,Dumbbell,History,AlertCircle} from 'lucide-react';
const Instagram=Camera;
import './styles.css';
const API='http://localhost:4000/api';
async function get(path, options){const r=await fetch(API+path,options);let data={};try{data=await r.json()}catch{}if(!r.ok)throw new Error(data.error||'Request failed');return data;}
const post=(path,body)=>get(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
const patchApi=(path,body)=>get(path,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});

function App(){
 const [d,setD]=useState(null),[tab,setTab]=useState('dashboard'),[note,setNote]=useState(''),[source,setSource]=useState('manual'),[toast,setToast]=useState(''),[loading,setLoading]=useState(true);
 async function load(){setLoading(true);try{setD(await get('/dashboard'));setToast('')}catch(e){setToast(e.message)}finally{setLoading(false)}}
 async function ingest(){if(!note.trim())return;try{await get('/resources',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source,title:note.split('\n')[0].slice(0,80),text:note,type:source})});setNote('');setToast('Captured and analyzed');await load()}catch(e){setToast(e.message)}}
 useEffect(()=>{load(); const id=setInterval(load,5000); return()=>clearInterval(id)},[]);
 if(loading&&!d)return <div className="center"><div><Brain size={36}/><p>Connecting to Study Agent…</p></div></div>;
 if(!d)return <div className="center"><div className="errorBox"><Brain size={36}/><h2>Study Agent backend isn't reachable</h2><p>{toast||'Start the server on http://localhost:4000 and try again.'}</p><button className="primary" onClick={load}>Retry</button></div></div>;
 const nav=[['dashboard','Dashboard'],['topics','Knowledge'],['resources','Resources'],['activity','Activity'],['plan','Plan'],['connections','Connections'],['debug','Debug']];
 return <div className="app"><aside><div className="brand"><Brain size={24}/><span>Study Agent</span></div>{nav.map(([id,label])=><button className={tab===id?'active':''} onClick={()=>setTab(id)} key={id}>{label}</button>)}<div className="sidecard"><div className="muted">Today's detected study</div><strong>{Math.floor(d.todayMinutes/60)}h {d.todayMinutes%60}m</strong><div className="muted">{d.recommendations[0]?`Next: ${d.recommendations[0].name}`:'Add study activity'}</div></div></aside>
 <main><header><div><div className="eyebrow">PERSONAL LEARNING INTELLIGENCE</div><h1>{tab==='dashboard'?'Good morning':nav.find(x=>x[0]===tab)?.[1]}</h1></div><div className="headerActions"><span className="toast">{toast}</span><button className="icon" onClick={load}><RefreshCw size={18}/></button></div></header>
 {tab==='dashboard'&&<Dashboard d={d} note={note} setNote={setNote} source={source} setSource={setSource} ingest={ingest} setTab={setTab} setToast={setToast}/>}
 {tab==='topics'&&<TopicView topics={d.topics}/>}
 {tab==='resources'&&<ResourceView setToast={setToast}/>}
 {tab==='activity'&&<ActivityView/>}
 {tab==='plan'&&<PlanView setToast={setToast}/>}
 {tab==='connections'&&<Connections setToast={setToast}/>}
 {tab==='debug'&&<DebugView/>}
 </main></div>
}

// --- Dashboard: generic "next" plus the typed recommendation lists (spec
// section 10) — LEARN_NEXT/PRACTICE_NEXT/REVIEW_NEXT/DEADLINE_TASK/
// READ_RESOURCE, each with its own deterministic "why".
const REC_TYPE_META={
 learnNext:{label:'Learn next',icon:GraduationCap,cls:'typeLearn'},
 practiceNext:{label:'Practice next',icon:Dumbbell,cls:'typePractice'},
 reviewNext:{label:'Review',icon:History,cls:'typeReview'},
 deadlineTasks:{label:'Deadlines',icon:CalendarDays,cls:'typeDeadline'},
 readResource:{label:'Worth reading',icon:BookOpen,cls:'typeRead'}
};
function useTyped(){
 const [typed,setTyped]=useState(null);
 useEffect(()=>{let live=true;async function load(){try{const t=await get('/recommendations/typed?limit=3');if(live)setTyped(t)}catch{}}load();const id=setInterval(load,7000);return()=>{live=false;clearInterval(id)}},[]);
 return typed;
}
function Dashboard({d,note,setNote,source,setSource,ingest,setTab,setToast}){
 const top=d.recommendations[0]; const typed=useTyped();
 return <>
 <div className="grid4"><Metric icon={<Clock3/>} label="Study today" value={`${Math.floor(d.todayMinutes/60)}h ${d.todayMinutes%60}m`}/><Metric icon={<BookOpen/>} label="Resources" value={d.resourceCount}/><Metric icon={<Activity/>} label="Activities" value={d.activityCount}/><Metric icon={<CalendarDays/>} label="Open tasks" value={d.upcoming.length}/></div>
 <section className="panel next"><div><div className="muted">RECOMMENDED NEXT</div><h2>{top?.name||'No recommendation yet'}</h2><p>{recommendationReason(top)}</p><div className="reasonChips">{(top?.why||[]).map(x=><span key={x}>{x}</span>)}</div><button className="secondary" onClick={()=>setTab('plan')}>Open study plan <ChevronRight size={15}/></button></div><div className="score"><Target size={18}/><strong>{Math.round((top?.score||0)*100)}</strong><small>priority</small></div></section>
 {typed&&<section className="panel"><div className="panelhead"><div><h3>What should I do next?</h3><span className="muted">five distinct recommendation types, each deterministically scored</span></div></div>
  <div className="typedGrid">{Object.entries(REC_TYPE_META).map(([key,meta])=>{
   const items=typed[key]||[]; const Icon=meta.icon;
   return <div className={`typedCol ${meta.cls}`} key={key}><div className="typedHead"><Icon size={15}/><span>{meta.label}</span></div>
    {items.length?items.map((it,i)=><div className="typedItem" key={i}><strong>{it.title}</strong>{it.reason?.length?<div className="typedReason">{it.reason.join(' · ')}</div>:null}{it.url&&<a className="resourceLink" href={it.url} target="_blank" rel="noreferrer">Open resource</a>}</div>):<div className="typedEmpty">Nothing right now</div>}
   </div>;
  })}</div></section>}
 <div className="twocol"><section className="panel"><div className="panelhead"><h3>Upcoming deadlines</h3><span className="muted">priority-aware</span></div>{d.upcoming.length?d.upcoming.map(t=><div className="row" key={t.id}><div><strong>{t.title}</strong><div className="muted">{(t.topics||[]).join(' · ')} · {t.priority}</div></div><time>{new Date(t.deadline).toLocaleDateString()}</time></div>):<div className="empty">No open deadlines.</div>}</section>
 <section className="panel"><div className="panelhead"><h3>Capture a resource</h3><span className="muted">DM · reel · group chat · mail</span></div><div className="sourceRow">{[['manual','Manual'],['instagram','Instagram'],['whatsapp','WhatsApp']].map(([id,label])=><button className={source===id?'selected source':'source'} onClick={()=>setSource(id)} key={id}>{id==='instagram'?<Instagram size={15}/>:id==='whatsapp'?<MessageCircle size={15}/>:<Upload size={15}/>} {label}</button>)}</div><textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="Paste a DM, group message, reel title/URL, assignment, note, or resource…"/><button className="primary" onClick={ingest}><Plus size={17}/> Analyze resource</button></section></div></>}
function Metric({icon,label,value}){return <div className="metric"><div className="metricIcon">{icon}</div><div><div className="muted">{label}</div><strong>{value}</strong></div></div>}
function recommendationReason(r){if(!r)return 'Add activity or resources and the agent will rank what you should learn next.';return `Current mastery is ${r.mastery}%. The engine combines deadlines, weakness, resource availability, recency and prerequisite readiness.`}

// --- Knowledge page: mastery breakdown (theory/practice/application),
// completionStatus, remaining work, staleness, and an expandable
// prerequisite/dependent graph view (spec sections 6/7/8).
const STATUS_LABEL={not_started:'Not started',learning:'Learning',practiced:'Practiced',mostly_complete:'Mostly complete',completed:'Completed',needs_review:'Needs review'};
function StatusBadge({status}){return <span className={`statusPill status-${status||'not_started'}`}>{STATUS_LABEL[status]||status||'Not started'}</span>}
function TopicView({topics}){
 const [openId,setOpenId]=useState(null),[graph,setGraph]=useState({});
 async function toggle(t){
  if(openId===t.id){setOpenId(null);return}
  setOpenId(t.id);
  if(!graph[t.id]){try{const [prereqs,deps]=await Promise.all([get(`/topics/${t.id}/prerequisites`),get(`/topics/${t.id}/dependents`)]);setGraph(g=>({...g,[t.id]:{prereqs,deps}}))}catch{setGraph(g=>({...g,[t.id]:{prereqs:[],deps:[]}}))}}
 }
 return <section className="panel"><div className="panelhead"><div><h3>Knowledge graph</h3><span className="muted">What you know versus what should come next</span></div></div><div className="topicGrid">{topics.map(t=><div className="topicCard" key={t.id}>
  <div className="topicTop" onClick={()=>toggle(t)} style={{cursor:'pointer'}}><div><strong>{t.name}</strong><div className="muted">{(t.prerequisites||[]).length?`needs: ${t.prerequisites.join(', ')}`:'foundation topic'}</div></div><div style={{textAlign:'right'}}><strong>{t.mastery}%</strong><div className="muted">{openId===t.id?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</div></div></div>
  <div className="bar"><span style={{width:`${t.mastery}%`}}/></div>
  <div className="subScores"><span title="Theory">T {t.theoryScore ?? 0}%</span><span title="Practice">P {t.practiceScore ?? 0}%</span><span title="Application">A {t.applicationScore ?? 0}%</span></div>
  <div className="topicMeta"><span>{t.studyMinutes||0} min</span><span>{t.practiceCount||0} practice</span><span>{t.resourceCount||0} resources</span></div>
  <div className="topicMeta2"><StatusBadge status={t.completionStatus}/>{t.remainingMinutes>0&&<span className="muted">{t.remainingMinutes} min remaining</span>}{t.completionStatus==='needs_review'&&t.evidence?.daysSinceStudied&&<span className="warnChip"><AlertCircle size={12}/> {t.evidence.daysSinceStudied}d since studied</span>}</div>
  {openId===t.id&&<div className="topicExpand">
   <div><span className="muted">Prerequisites</span>{graph[t.id]?.prereqs?.length?graph[t.id].prereqs.map(p=><span className="chip" key={p.id}>{p.name} ({p.knowledgeState?.masteryScore ?? 0}%)</span>):<span className="muted"> none</span>}</div>
   <div><span className="muted">Unlocks</span>{graph[t.id]?.deps?.length?graph[t.id].deps.map(p=><span className="chip" key={p.id}>{p.name}</span>):<span className="muted"> nothing yet</span>}</div>
  </div>}
 </div>)}</div></section>}

// --- Resources page: real fields from the pipeline (subject/topics,
// sourceType, visitCount, status) plus the [Mark studied]/[Set topic]/
// [Archive] actions from spec section 17, now backed by a real PATCH endpoint.
function ResourceView({setToast}){
 const [items,setItems]=useState([]),[loading,setLoading]=useState(true),[filter,setFilter]=useState('all'),[topicDraft,setTopicDraft]=useState({});
 async function load(){setLoading(true);try{setItems(await get('/resources'))}finally{setLoading(false)}}
 useEffect(()=>{load();const id=setInterval(load,5000);return()=>clearInterval(id)},[]);
 async function markStudied(r){try{await patchApi(`/resources/${r.id}`,{status:'studied'});setToast('Marked studied');load()}catch(e){setToast(e.message)}}
 async function archive(r){try{await patchApi(`/resources/${r.id}`,{status:'archived'});setToast('Archived');load()}catch(e){setToast(e.message)}}
 async function setTopic(r){const name=(topicDraft[r.id]||'').trim();if(!name)return;try{await patchApi(`/resources/${r.id}`,{topicName:name});setToast(`Tagged with ${name}`);setTopicDraft(d=>({...d,[r.id]:''}));load()}catch(e){setToast(e.message)}}
 const filtered=filter==='all'?items:items.filter(r=>(r.status||'unreviewed')===filter);
 return <section className="panel"><div className="panelhead"><div><h3>Resources</h3><span className="muted">Detected from browser activity and explicit captures</span></div><div style={{display:'flex',gap:8,alignItems:'center'}}><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All</option><option value="unreviewed">Unreviewed</option><option value="unclassified">Unclassified</option><option value="studied">Studied</option><option value="archived">Archived</option></select><button className="icon" onClick={load}><RefreshCw size={16}/></button></div></div>
 {loading&&!items.length?<div className="empty">Loading resources…</div>:filtered.length?filtered.map(r=><div className="resourceCard" key={r.id}>
  <div className="resourceHead"><div><strong>{r.title}</strong><div className="muted">{r.source} · {r.sourceType||r.type||'link'} · {r.subject||'General'}{(r.topics||[]).length?` · ${r.topics.join(' · ')}`:''}</div></div><span className={`pill status-${r.status||'unreviewed'}`}>{r.status||'unreviewed'}</span></div>
  <div className="resourceSummary">{r.description||r.summary||'Captured study resource.'}</div>
  <div className="resourceMeta muted">{r.visitCount?`${r.visitCount} visit${r.visitCount===1?'':'s'}`:''}{r.totalStudySeconds?` · ${Math.round(r.totalStudySeconds/60)} min studied`:''}{typeof r.studyRelevance==='number'?` · relevance ${Math.round(r.studyRelevance*100)}%`:''}</div>
  <div className="resourceActions">{r.url&&<a href={r.url} target="_blank" rel="noreferrer" className="resourceLink">Open resource</a>}
   <button className="tinyBtn" onClick={()=>markStudied(r)}><CheckCircle2 size={13}/> Mark studied</button>
   <button className="tinyBtn" onClick={()=>archive(r)}><Archive size={13}/> Archive</button>
   <span className="tagInputRow"><input className="tagInput" placeholder="set topic…" value={topicDraft[r.id]||''} onChange={e=>setTopicDraft(d=>({...d,[r.id]:e.target.value}))} onKeyDown={e=>{if(e.key==='Enter')setTopic(r)}}/><button className="tinyBtn" onClick={()=>setTopic(r)}><Tag size={13}/> Set</button></span>
  </div>
 </div>):<div className="empty">No resources match this filter.</div>}</section>}

function ActivityView(){const [items,setItems]=useState([]);async function load(){try{setItems(await get('/activities'))}catch{}}useEffect(()=>{load();const id=setInterval(load,5000);return()=>clearInterval(id)},[]);return <section className="panel"><div className="panelhead"><h3>Activity log</h3><span className="muted">browser + imported events</span></div>{items.length?items.map(a=><div className="row" key={a.id}><div><strong>{a.title||a.url||'Activity'}</strong><div className="muted">{a.source} · {(a.topics||[]).join(' · ')} · {new Date(a.timestamp).toLocaleString()}{a.status&&a.status!=='completed'?` · ${a.status}`:''}</div></div><span className="pill">{a.category||'…'}</span></div>):<div className="empty">No activity yet.</div>}</section>}

// --- Plan page: full session state machine (start/pause/resume/complete/
// skip) instead of just start/finish, with remaining-work + schedule-
// confidence annotations from the adaptive planner (spec section 13).
function PlanView({setToast}){
 const [plan,setPlan]=useState([]),[days,setDays]=useState(7),[loading,setLoading]=useState(true),[active,setActive]=useState(null);
 async function load(){setLoading(true);try{setPlan(await get('/plan?days='+days))}catch(e){setToast(e.message)}finally{setLoading(false)}}
 useEffect(()=>{load();const id=setInterval(load,5000);return()=>clearInterval(id)},[days]);
 async function start(item){try{const s=await post('/sessions',{type:item.kind==='recommendation'?'study':'task',title:item.title,topics:item.topics,plannedMinutes:item.durationMinutes});await post(`/sessions/${s.id}/start`);setActive({id:s.id,item,status:'active'});setToast('Session started — study, then pause/finish/skip it.')}catch(e){setToast(e.message)}}
 async function pause(){if(!active)return;try{await post(`/sessions/${active.id}/pause`);setActive(a=>({...a,status:'paused'}));setToast('Paused')}catch(e){setToast(e.message)}}
 async function resume(){if(!active)return;try{await post(`/sessions/${active.id}/resume`);setActive(a=>({...a,status:'active'}));setToast('Resumed')}catch(e){setToast(e.message)}}
 async function finish(){if(!active){setToast('Start a session first.');return}try{await post(`/sessions/${active.id}/complete`,{actualMinutes:active.item.durationMinutes});setActive(null);setToast('Session completed; mastery updated.');load()}catch(e){setToast(e.message)}}
 async function skip(){if(!active){setToast('Start a session first.');return}try{await post(`/sessions/${active.id}/skip`,{});setActive(null);setToast('Session skipped.');load()}catch(e){setToast(e.message)}}
 async function completeTask(item){if(!item.taskId){setToast('This is a learning recommendation; use the session controls instead.');return}try{await patchApi(`/tasks/${item.taskId}`,{completed:true});setToast('Task completed; plan rebalanced.');load()}catch(e){setToast(e.message)}}
 async function addCalendar(item){try{const start=new Date(item.date),end=new Date(start.getTime()+item.durationMinutes*60000);await post('/connectors/outlook/calendar',{title:item.title,start:start.toISOString(),end:end.toISOString(),topics:item.topics});setToast('Added to Outlook calendar')}catch(e){setToast(e.message)}}
 return <section className="panel"><div className="panelhead"><div><h3>Adaptive study plan</h3><span className="muted">Finish or skip something and the next plan recalculates.</span></div><div><label className="muted">Days </label><select value={days} onChange={e=>setDays(e.target.value)}><option>3</option><option>5</option><option>7</option></select></div></div>
 {loading?<div className="empty">Replanning…</div>:plan.length?plan.map((x,i)=>{const isActiveRow=active?.item===x;return <div className={`planRow ${isActiveRow?'session-active':''}`} key={i}>
  <div className="planTime"><strong>{new Date(x.date).toLocaleDateString([], {weekday:'short'})}</strong><span>{new Date(x.date).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</span></div>
  <div className="planMain"><strong>{x.title}</strong><div className="muted">{x.durationMinutes} min · {(x.topics||[]).join(' · ')}{x.deadline?` · due ${new Date(x.deadline).toLocaleDateString()}`:''}</div>
   {(x.remainingMinutes!=null||x.scheduleConfidence!=null)&&<div className="planFeedback muted">{x.remainingMinutes!=null?`${x.remainingMinutes} min remaining toward this topic`:''}{x.scheduleConfidence!=null&&x.scheduleConfidence<1?` · confidence ${Math.round(x.scheduleConfidence*100)}%${x.skips?` (skipped ${x.skips}x)`:''}`:''}</div>}
  </div>
  <div className="planActions">
   {isActiveRow?<>
    {active.status==='active'?<button className="icon" title="Pause" onClick={pause}><Pause size={16}/></button>:<button className="icon" title="Resume" onClick={resume}><Play size={16}/></button>}
    <button className="icon" title="Finish session" onClick={finish}><CheckCircle2 size={16}/></button>
    <button className="icon" title="Skip" onClick={skip}><SkipForward size={16}/></button>
   </>:<button className="icon" title="Start session" onClick={()=>start(x)}><Play size={16}/></button>}
   <button className="icon" title="Complete task" onClick={()=>completeTask(x)}><CheckCircle2 size={16}/></button>
   <button className="icon" title="Add to Outlook" onClick={()=>addCalendar(x)}><Mail size={16}/></button>
  </div>
 </div>}):<div className="empty">Nothing scheduled.</div>}</section>}

function Connections({setToast}){const [status,setStatus]=useState(null);async function load(){try{setStatus(await get('/outlook/status'))}catch(e){setToast(e.message)}}useEffect(()=>{load()},[]);async function sync(){try{const x=await get('/connectors/outlook/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});setToast(`Outlook sync imported ${x.count} resources`);load()}catch(e){setToast(e.message)}}return <><section className="panel"><div className="panelhead"><h3><Mail size={17}/> Outlook / Microsoft 365</h3><span className={status?.connected?'pill success':'pill'}>{status?.connected?'Connected':'Not connected'}</span></div><p className="muted">Authorized mail can become resources, deadlines and calendar sessions.</p>{status?.configured?<div className="buttonRow"><a className="primary linkBtn" href={API+'/connectors/outlook/authorize'}>Connect Outlook</a><button className="secondary" onClick={sync} disabled={!status?.connected}>Sync inbox</button></div>:<pre className="env">Create server/.env from server/.env.example and add your Microsoft Entra application credentials.</pre>}</section><section className="panel"><div className="panelhead"><h3>Instagram / WhatsApp</h3><span className="muted">explicit capture</span></div><p className="muted">Use the capture box or an approved share flow to send DMs, saved reels, group-chat resources or links into the learning graph.</p><div className="socialCards"><div><Instagram/><strong>Instagram</strong><span>DMs + saved content → capture/share</span></div><div><MessageCircle/><strong>WhatsApp</strong><span>Group resources → capture/share</span></div></div></section><section className="panel"><div className="panelhead"><h3><Settings2 size={17}/> Privacy boundary</h3></div><p className="muted">Browser collection is metadata-only. Cross-platform private content is ingested only through authorized/explicit connectors.</p></section></>}

// --- Debug page (spec section 23): the pipeline event trail, grouped by
// activity so you can see EVENT_RECEIVED -> ... -> KNOWLEDGE_UPDATED for
// any given piece of activity in order, instead of a flat log.
function DebugView(){
 const [events,setEvents]=useState([]),[loading,setLoading]=useState(true);
 async function load(){setLoading(true);try{const r=await get('/debug/pipeline?limit=200');setEvents(r.events||[])}catch{}finally{setLoading(false)}}
 useEffect(()=>{load();const id=setInterval(load,4000);return()=>clearInterval(id)},[]);
 const groups=useMemo(()=>{
  const byId=new Map();
  for(const e of events){const key=e.activityId||'(no activity)';if(!byId.has(key))byId.set(key,[]);byId.get(key).push(e)}
  for(const list of byId.values())list.reverse(); // chronological within a group; events[] itself is newest-first overall
  return [...byId.entries()];
 },[events]);
 return <section className="panel"><div className="panelhead"><div><h3><Bug size={16}/> Pipeline debug</h3><span className="muted">EVENT_RECEIVED → ... → KNOWLEDGE_UPDATED, per activity/session</span></div><button className="icon" onClick={load}><RefreshCw size={16}/></button></div>
 {loading&&!events.length?<div className="empty">Loading…</div>:groups.length?groups.map(([id,list])=><div className="debugGroup" key={id}>
  <div className="debugGroupHead"><code>{id}</code></div>
  <div className="debugStages">{list.map((e,i)=><div className="debugStage" key={i}><span className={`stagePill stage-${e.stage}`}>{e.stage}</span><span className="muted">{new Date(e.at).toLocaleTimeString()}</span>{e.meta&&Object.keys(e.meta).length?<span className="debugMeta">{JSON.stringify(e.meta)}</span>:null}</div>)}</div>
 </div>):<div className="empty">No pipeline activity yet — visit a study page or POST an event.</div>}</section>}

createRoot(document.getElementById('root')).render(<App/>);
