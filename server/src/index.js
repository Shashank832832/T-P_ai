import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import {z} from 'zod';
import {readDb,writeDb,uid,withDb} from './store.js';
import {analyze} from './ai.js';
import {computeTopicStates,recommend,buildPlan,knowledgeGraph} from './engine.js';
import {seed} from './seed.js';
import {migrate} from './migrate.js';
import {enqueueProcessing,logEvent,ensureSubject,ensureTopic} from './pipeline.js';
import {addEvidence,updateKnowledgeState,applyDecay} from './mastery.js';
import {getPrerequisites,getDependents,getRelatedTopics,readyTopics} from './graph.js';
import {buildTypedRecommendations,recommendResourcesForTopic} from './recommendations.js';
import {normalizeUrl} from './urlNormalize.js';
import { createAuthUrl, exchangeCode, syncOutlook, outlookStatus, outlookConfig, createCalendarEvent } from './outlook.js';

await seed();
await migrate();
const app=express(); app.use(cors()); app.use(express.json({limit:'2mb'}));
const port=process.env.PORT||4000;

app.get('/api/health',(req,res)=>res.json({ok:true,service:'study-agent'}));
app.get('/api/dashboard',async(req,res)=>{const db=await readDb(); const topics=computeTopicStates(db); const recommendations=recommend(db); const upcoming=db.tasks.filter(t=>!t.completed).sort((a,b)=>new Date(a.deadline)-new Date(b.deadline)).slice(0,5); const today=new Date().toDateString(); const todayMinutes=db.activities.filter(a=>new Date(a.timestamp).toDateString()===today&&a.category==='study').reduce((n,a)=>n+(a.durationMinutes||0),0); res.json({topics,recommendations,upcoming,todayMinutes,activityCount:db.activities.length,resourceCount:db.resources.length});});
app.get('/api/topics',async(req,res)=>{const db=await readDb();res.json(computeTopicStates(db));});
app.get('/api/recommendations',async(req,res)=>{const db=await readDb();res.json(recommend(db));});

// Typed recommendations (spec section 10): five distinct lists instead of
// one generic ranking. All scoring is deterministic (engine.js's
// scoreTopic()/local math) — no LLM call decides or reorders anything here.
app.get('/api/recommendations/typed',async(req,res)=>{
  const db=await readDb();
  res.json(buildTypedRecommendations(db, Number(req.query.limit)||5));
});

// Resource recommendation for a chosen topic (spec section 11) — "once a
// topic is selected, find the best resources the user already has."
app.get('/api/topics/:id/resources',async(req,res)=>{
  const db=await readDb();
  if(!(db.topics||[]).some(t=>t.id===req.params.id)) return res.status(404).json({error:'unknown topicId'});
  res.json(recommendResourcesForTopic(db, req.params.id, Number(req.query.limit)||5));
});
app.get('/api/plan',async(req,res)=>{const db=await readDb();res.json(buildPlan(db,Number(req.query.days)||7));});
app.get('/api/graph',async(req,res)=>{const db=await readDb();res.json(knowledgeGraph(db));});
app.get('/api/activities',async(req,res)=>{const db=await readDb();res.json(db.activities.slice(-100).reverse());});
app.get('/api/resources',async(req,res)=>{const db=await readDb();res.json(db.resources.slice(-100).reverse());});

// Spec section 17: "[Mark studied] [Set topic] [Archive]" buttons need a
// real write endpoint — this didn't exist before Phase 5, resources were
// only ever written by the pipeline itself.
app.patch('/api/resources/:id',async(req,res)=>{
  const result=await withDb(db=>{
    const r=(db.resources||[]).find(x=>x.id===req.params.id);
    if(!r)return {error:'not_found'};
    for(const key of ['status','description'])if(key in req.body)r[key]=req.body[key];
    if(req.body.topicName){
      const subjectId=r.subjectId||ensureSubject(db,r.subject||'General');
      const topicId=ensureTopic(db,req.body.topicName,subjectId);
      r.topicIds=[...new Set([...(r.topicIds||[]),topicId])];
      r.topics=[...new Set([...(r.topics||[]),req.body.topicName])];
      logEvent(db,'RESOURCE_UPDATED',r.id,{via:'manual_set_topic',topicId});
    }
    return r;
  });
  if(result?.error==='not_found')return res.status(404).json({error:'resource not found'});
  res.json(result);
});
app.get('/api/tasks',async(req,res)=>{const db=await readDb();res.json(db.tasks);});
app.get('/api/outlook/status',async(req,res)=>res.json(await outlookStatus()));
app.get('/api/outlook/config',async(req,res)=>res.json(outlookConfig()));
app.get('/api/connectors/outlook/authorize',async(req,res)=>{ try { const x=createAuthUrl(); const db=await readDb(); db.integration=db.integration||{}; db.integration.outlookState=x.state; await writeDb(db); res.redirect(x.url); } catch(e) { res.status(400).json({error:e.message}); }});
app.get('/api/connectors/outlook/callback',async(req,res)=>{ try { if(!req.query.code) throw new Error(req.query.error_description || 'Authorization failed'); const db=await readDb(); if(db.integration?.outlookState && db.integration.outlookState!==req.query.state) throw new Error('Invalid OAuth state'); const tokens=await exchangeCode(req.query.code); db.integration=db.integration||{}; delete db.integration.outlookState; db.integration.outlook={...tokens,savedAt:new Date().toISOString()}; await writeDb(db); res.redirect('http://localhost:5173/?outlook=connected'); } catch(e) { res.status(400).send(`<h2>Outlook connection failed</h2><pre>${e.message}</pre><p>Return to the Study Agent and check your environment variables.</p>`); }});
app.post('/api/connectors/outlook/sync',async(req,res)=>{ try { res.json(await syncOutlook(Number(req.body?.limit)||25)); } catch(e) { res.status(400).json({error:e.message}); }});
app.post('/api/connectors/outlook/calendar',async(req,res)=>{ try { const schema=z.object({title:z.string(),start:z.string(),end:z.string(),body:z.string().optional(),topics:z.array(z.string()).optional()}); const input=schema.parse(req.body); res.json(await createCalendarEvent(input)); } catch(e) { res.status(400).json({error:e.message}); }});
// Shared by /api/import/social and /api/resources (manual capture from the
// dashboard) — both do a small, synchronous capture-and-classify, unlike
// the high-frequency browser event pipeline which is async.
async function captureResource(input){
  let analysis;
  try { analysis = await analyze(input); }
  catch(e) { analysis = {category:'other',subject:'General',topics:[],resourceType:'link',confidence:0,summary:'',isResourceCandidate:false}; }
  return withDb(db => {
    const activityId = uid('act');
    const topics = analysis.topics || [];
    const subjectId = ensureSubject(db, analysis.subject);
    const topicIds = topics.map(name => ensureTopic(db, name, subjectId)).filter(Boolean);
    const resource = {
      id: uid('res'), title: input.title, url: input.url || '',
      normalizedUrl: input.url ? normalizeUrl(input.url) : '',
      source: input.source, sourceType: input.type || 'link',
      description: analysis.summary || '', extractedText: (input.text || '').slice(0, 4000),
      createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      totalStudySeconds: 0, totalStudyMinutes: 0, studyRelevance: Number(analysis.confidence) || 0,
      subject: analysis.subject, subjectId, topics, topicIds, subtopics: analysis.subtopics || [],
      status: analysis.isResourceCandidate ? 'unreviewed' : 'unclassified', visitCount: 1, metadata: {}
    };
    db.resources.push(resource);
    db.activities.push({
      id: activityId, source: input.source, title: input.title, text: input.text || '', url: input.url || '',
      timestamp: new Date().toISOString(), durationMinutes: 0, category: analysis.category, subject: analysis.subject,
      topics, topicIds, resourceId: resource.id, status: 'completed', semanticAnalysisStatus: 'completed', retryCount: 0
    });
    for (const topicId of topicIds) addEvidence(db, topicId, 'watched_resource', 0, activityId);
    for (const topicId of topicIds) updateKnowledgeState(db, topicId);
    logEvent(db, 'RESOURCE_CREATED', activityId, {resourceId: resource.id, source: input.source});
    return resource;
  });
}

app.post('/api/import/social',async(req,res)=>{
  const schema=z.object({source:z.enum(['instagram','whatsapp']),title:z.string(),text:z.string().optional(),url:z.string().optional(),type:z.string().optional()});
  let input; try { input = schema.parse(req.body); } catch(e) { return res.status(400).json({error: e.message}); }
  res.json(await captureResource(input));
});

// This was missing entirely — the dashboard's "Capture a resource" manual
// textbox has been calling POST /api/resources since before Phase 1, and
// there has never been a handler for it (only GET existed). Found while
// cross-checking every endpoint the Phase 5 frontend calls against what the
// backend actually registers — a real pre-existing gap, not introduced here.
app.post('/api/resources',async(req,res)=>{
  const schema=z.object({source:z.string(),title:z.string(),text:z.string().optional(),url:z.string().optional(),type:z.string().optional()});
  let input; try { input = schema.parse(req.body); } catch(e) { return res.status(400).json({error: e.message}); }
  res.json(await captureResource(input));
});

// Chrome extension posts here. This now returns as soon as the raw activity
// is durably saved (202) and hands the LLM/topic/resource/knowledge work off
// to the background pipeline (spec section 19) — the extension request never
// blocks on a Gemini call, and a slow/unavailable AI call can no longer stall
// or lose an event (spec section 20).
app.post('/api/events',async(req,res)=>{
  const schema=z.object({source:z.string(),title:z.string().optional(),text:z.string().optional(),selection:z.string().optional(),headings:z.array(z.string()).optional(),meta:z.array(z.string()).optional(),url:z.string().optional(),timestamp:z.string().optional(),durationMinutes:z.number().optional(),kind:z.string().optional()});
  let input;
  try { input = schema.parse(req.body); } catch(e) { return res.status(400).json({error: e.message}); }

  const activityId = uid('act');
  await withDb(db => {
    logEvent(db, 'EVENT_RECEIVED', activityId, {source: input.source, url: input.url || null});
    db.activities.push({
      id: activityId, ...input,
      timestamp: input.timestamp || new Date().toISOString(),
      durationMinutes: Number(input.durationMinutes) || 0,
      status: 'pending', semanticAnalysisStatus: 'pending', retryCount: 0,
      category: null, subject: null, topics: [], topicIds: [], resourceId: null
    });
  });

  res.status(202).json({activityId, status: 'pending'});
  enqueueProcessing(activityId);
});

app.get('/api/activities/:id',async(req,res)=>{
  const db=await readDb();
  const activity=db.activities.find(a=>a.id===req.params.id);
  if(!activity) return res.status(404).json({error:'not found'});
  res.json(activity);
});

app.get('/api/subjects',async(req,res)=>{const db=await readDb();res.json(db.subjects||[]);});

app.get('/api/knowledge',async(req,res)=>{
  const db=await readDb();
  const topicsById=new Map((db.topics||[]).map(t=>[t.id,t]));
  const states=(db.knowledgeStates||[]).map(k=>{
    const decayed=applyDecay(k);
    return {...decayed,topicName:topicsById.get(k.topicId)?.name||null,subjectId:topicsById.get(k.topicId)?.subjectId||null};
  });
  res.json(states);
});

// Prerequisite graph reads (spec section 6). Structural questions only —
// these don't rank/recommend (that's engine.js's recommend(), Phase 3).
app.get('/api/topics/:id/prerequisites',async(req,res)=>{const db=await readDb();res.json(getPrerequisites(db,req.params.id));});
app.get('/api/topics/:id/dependents',async(req,res)=>{const db=await readDb();res.json(getDependents(db,req.params.id));});
app.get('/api/topics/:id/related',async(req,res)=>{const db=await readDb();res.json(getRelatedTopics(db,req.params.id));});
app.get('/api/graph/ready',async(req,res)=>{const db=await readDb();res.json(readyTopics(db,req.query.subjectId||null));});

// Lets a study session (or any future connector) record concrete practice
// evidence — "solved a medium LeetCode problem", "passed a quiz" — through
// the same evidence -> KnowledgeState path activities use, rather than an
// LLM being able to assert a mastery number directly (spec section 7).
app.post('/api/evidence',async(req,res)=>{
  const schema=z.object({topicId:z.string(),type:z.enum(['solved_easy','solved_medium','solved_hard','quiz_completed','study_session','reviewed_topic','completed_assignment','wrote_code','asked_question']),minutes:z.number().optional(),sourceId:z.string().optional()});
  let input;
  try { input = schema.parse(req.body); } catch(e) { return res.status(400).json({error: e.message}); }
  const result = await withDb(db => {
    if(!(db.topics||[]).some(t=>t.id===input.topicId)) return {error:'unknown topicId'};
    addEvidence(db, input.topicId, input.type, input.minutes || 0, input.sourceId || null);
    updateKnowledgeState(db, input.topicId);
    logEvent(db,'KNOWLEDGE_UPDATED', input.sourceId || input.topicId, {topicId: input.topicId, type: input.type});
    return (db.knowledgeStates||[]).find(k=>k.topicId===input.topicId && k.userId==='local-user');
  });
  if(result?.error) return res.status(400).json(result);
  res.json(result);
});

// Debug/observability endpoint (spec sections 22/23). Not a UI page yet
// (that's a later phase) but the pipeline stage trail is queryable now.
app.get('/api/debug/pipeline',async(req,res)=>{
  const db=await readDb();
  let events=(db.eventLog||[]).slice().reverse();
  if(req.query.activityId) events=events.filter(e=>e.activityId===req.query.activityId);
  res.json({events:events.slice(0,Number(req.query.limit)||100)});
});

// These go through withDb (not raw readDb/writeDb) so a task/session write
// can never land between the pipeline's read and write and get silently
// clobbered (spec section 25).
app.post('/api/tasks',async(req,res)=>{const task=await withDb(db=>{const t={id:uid('task'),completed:false,estimatedMinutes:60,priority:'medium',...req.body};db.tasks.push(t);return t;});res.json(task);});
app.patch('/api/tasks/:id',async(req,res)=>{const result=await withDb(db=>{const t=db.tasks.find(x=>x.id===req.params.id);if(!t)return {error:'not found'};Object.assign(t,req.body);return t;});if(result?.error)return res.status(404).json(result);res.json(result);});
app.get('/api/sessions',async(req,res)=>{const db=await readDb();res.json((db.sessions||[]).slice(-100).reverse());});

// Spec section 12: "Allow the user to start session, pause, resume, finish,
// mark completed, mark skipped." Time actually spent is tracked as
// accumulated minutes across active segments (so pause/resume doesn't
// double-count or lose elapsed time), separate from plannedMinutes — the
// evidence written on completion is always the real elapsed time, an
// explicit override, or (as a last resort, if neither is available)
// plannedMinutes.
function activeMinutes(s, now){
  let mins=s.accumulatedMinutes||0;
  if(s.status==='active' && s.currentSegmentStart) mins += (now-new Date(s.currentSegmentStart).getTime())/60000;
  return mins;
}
function resolveTopicIds(db,s){
  if (s.topicIds && s.topicIds.length) return s.topicIds;
  return (s.topics||[]).map(name=>(db.topics||[]).find(t=>t.name===name)?.id).filter(Boolean);
}

app.post('/api/sessions',async(req,res)=>{
  const session=await withDb(db=>{
    const topicNames=req.body?.topics||[];
    const s={
      id:uid('session'),createdAt:new Date().toISOString(),status:'planned',completed:false,
      startTime:null,endTime:null,accumulatedMinutes:0,currentSegmentStart:null,actualMinutes:0,notes:'',
      ...req.body,
      topics:topicNames,topicIds:topicNames.map(name=>(db.topics||[]).find(t=>t.name===name)?.id).filter(Boolean)
    };
    db.sessions.push(s);
    return s;
  });
  res.json(session);
});

app.post('/api/sessions/:id/start',async(req,res)=>{
  const result=await withDb(db=>{
    const s=db.sessions.find(x=>x.id===req.params.id);
    if(!s)return {error:'not_found'};
    if(s.status==='completed'||s.status==='skipped')return {error:`session already ${s.status}`};
    const now=new Date().toISOString();
    if(!s.startTime)s.startTime=now;
    s.status='active'; s.currentSegmentStart=now;
    return s;
  });
  if(result?.error==='not_found')return res.status(404).json({error:'session not found'});
  if(result?.error)return res.status(400).json(result);
  res.json(result);
});

app.post('/api/sessions/:id/pause',async(req,res)=>{
  const result=await withDb(db=>{
    const s=db.sessions.find(x=>x.id===req.params.id);
    if(!s)return {error:'not_found'};
    if(s.status!=='active')return {error:`cannot pause a session that is ${s.status}`};
    s.accumulatedMinutes=activeMinutes(s,Date.now());
    s.currentSegmentStart=null; s.status='paused';
    return s;
  });
  if(result?.error==='not_found')return res.status(404).json({error:'session not found'});
  if(result?.error)return res.status(400).json(result);
  res.json(result);
});

app.post('/api/sessions/:id/resume',async(req,res)=>{
  const result=await withDb(db=>{
    const s=db.sessions.find(x=>x.id===req.params.id);
    if(!s)return {error:'not_found'};
    if(s.status!=='paused')return {error:`cannot resume a session that is ${s.status}`};
    s.currentSegmentStart=new Date().toISOString(); s.status='active';
    return s;
  });
  if(result?.error==='not_found')return res.status(404).json({error:'session not found'});
  if(result?.error)return res.status(400).json(result);
  res.json(result);
});

app.post('/api/sessions/:id/complete',async(req,res)=>{
  const result=await withDb(db=>{
    const s=db.sessions.find(x=>x.id===req.params.id);
    if(!s)return {error:'not_found'};
    if(s.status==='completed'||s.status==='skipped')return {error:`session already ${s.status}`};
    const computedMinutes=activeMinutes(s,Date.now());
    s.accumulatedMinutes=computedMinutes; s.currentSegmentStart=null;
    s.status='completed'; s.completed=true;
    s.completedAt=new Date().toISOString(); s.endTime=s.completedAt;
    // Spec section 13: the evidence written is the REAL elapsed time (or an
    // explicit override), never plannedMinutes — that's what lets the
    // planner notice a session under-delivered instead of assuming the
    // planned block's worth of work happened.
    s.actualMinutes=Number(req.body?.actualMinutes)||Math.round(computedMinutes)||Number(s.plannedMinutes)||0;
    if(req.body?.notes)s.notes=req.body.notes;
    const topicIds=resolveTopicIds(db,s); s.topicIds=topicIds;
    for(const topicId of topicIds){
      addEvidence(db,topicId,'study_session',s.actualMinutes,s.id);
      if(s.type==='practice')addEvidence(db,topicId,'solved_medium',0,s.id);
      if(s.type==='review')addEvidence(db,topicId,'reviewed_topic',0,s.id);
    }
    for(const topicId of topicIds){updateKnowledgeState(db,topicId);logEvent(db,'KNOWLEDGE_UPDATED',s.id,{topicId,via:'session_complete'});}
    return s;
  });
  if(result?.error==='not_found')return res.status(404).json({error:'session not found'});
  if(result?.error)return res.status(400).json(result);
  res.json(result);
});

// Spec section 13: "If user repeatedly skips a topic: reduce schedule
// confidence." Partial credit is written only if real time was actually
// logged before skipping (>=5 min) — skipping cold writes no evidence at
// all, consistent with section 8's "not completed just because it was
// opened."
app.post('/api/sessions/:id/skip',async(req,res)=>{
  const result=await withDb(db=>{
    const s=db.sessions.find(x=>x.id===req.params.id);
    if(!s)return {error:'not_found'};
    if(s.status==='completed'||s.status==='skipped')return {error:`session already ${s.status}`};
    const computedMinutes=activeMinutes(s,Date.now());
    s.status='skipped'; s.currentSegmentStart=null; s.accumulatedMinutes=computedMinutes;
    s.endTime=new Date().toISOString();
    if(req.body?.notes)s.notes=req.body.notes;
    const topicIds=resolveTopicIds(db,s); s.topicIds=topicIds;
    if(computedMinutes>=5){
      for(const topicId of topicIds)addEvidence(db,topicId,'study_session',Math.round(computedMinutes),s.id);
      for(const topicId of topicIds){updateKnowledgeState(db,topicId);logEvent(db,'KNOWLEDGE_UPDATED',s.id,{topicId,via:'session_skip_partial'});}
    }
    logEvent(db,'SESSION_SKIPPED',s.id,{topicIds,partialMinutes:Math.round(computedMinutes)});
    return s;
  });
  if(result?.error==='not_found')return res.status(404).json({error:'session not found'});
  if(result?.error)return res.status(400).json(result);
  res.json(result);
});

app.listen(port,()=>console.log(`Study Agent API running on http://localhost:${port}`));
