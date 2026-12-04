const SUBJECTS = {
  'Data Structures & Algorithms': ['array','binary search','linked list','tree','graph','dfs','bfs','dijkstra','dynamic programming','sorting','heap','stack','queue','algorithm','leetcode'],
  'Database Management Systems': ['database','dbms','sql','normalization','1nf','2nf','3nf','bcnf','transaction','indexing','query optimization'],
  'Operating Systems': ['operating system','process','thread','deadlock','scheduling','memory management','file system','virtual memory','cpu scheduling'],
  'Computer Networks': ['computer network','tcp','udp','http','dns','network','subnet','routing','socket','congestion'],
  'Signals & Systems': ['signals','systems','fourier','laplace','convolution','sampling','z transform','dsp','frequency response'],
  'Web Development': ['react','javascript','typescript','node','express','html','css','frontend','backend','web'],
  'Machine Learning': ['machine learning','neural network','regression','classification','clustering','pytorch','tensorflow','transformer'],
  'Computer Architecture': ['computer architecture','cpu','pipeline','cache','instruction set','assembly','risc','verilog']
};
const TOPIC_RULES = [
  ['Dijkstra','dijkstra'],['Bellman-Ford','bellman[- ]ford'],['Minimum Spanning Tree','minimum spanning tree|mst'],['Graphs','graph theory|graphs?'],
  ['BFS','\bbfs\b|breadth[- ]first'],['DFS','\bdfs\b|depth[- ]first'],['Dynamic Programming','dynamic programming|\bdp\b'],['Arrays','arrays?'],['Binary Search','binary search'],['Linked Lists','linked list'],['Trees','binary tree|trees?'],
  ['SQL','\bsql\b'],['Normalization','normalization|1nf|2nf|3nf'],['BCNF','\bbcnf\b'],['Transactions','transactions?|acid properties'],['Processes','processes?'],['Threads','threads?'],['Deadlocks','deadlocks?'],['CPU Scheduling','cpu scheduling|round robin|scheduling algorithms'],['Memory Management','memory management|virtual memory|paging|segmentation'],
  ['TCP/UDP','\btcp\b|\budp\b'],['HTTP','\bhttp\b'],['DNS','\bdns\b'],['Routing','routing|distance vector|link state'],
  ['Fourier Transform','fourier transform|fourier series'],['Laplace Transform','laplace transform'],['Convolution','convolution'],['Sampling','sampling theorem|sampling'],['Z Transform','z[- ]transform'],
  ['React','\breact\b|reactjs'],['Node.js','\bnode\.?js\b|nodejs'],['JavaScript','\bjavascript\b|\bjs\b'],['TypeScript','\btypescript\b|\bts\b'],['Express','\bexpress\.?js\b|express'],
  ['Machine Learning','machine learning|\bml\b'],['Regression','regression'],['Classification','classification'],['Neural Networks','neural network'],['Transformers','transformer architecture|transformers?'],
  ['Computer Architecture','computer architecture'],['Pipelining','pipelining|pipeline hazards'],['Cache Memory','cache memory|cpu cache'],['RISC','\brisc\b']
];
function combined(input){return [input.title,input.name,input.subject,input.description,input.text,input.selection,(input.headings||[]).join(' '),(input.meta||[]).join(' ')].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();}
function heuristic(input){
 const raw=combined(input), t=raw.toLowerCase(), url=String(input.url||'').toLowerCase();
 const topics=TOPIC_RULES.filter(([,rx])=>new RegExp(rx,'i').test(raw)).map(([n])=>n).slice(0,8);
 const subject=Object.entries(SUBJECTS).map(([s,ws])=>[s,ws.reduce((n,w)=>n+(t.includes(w)?1:0),0)]).sort((a,b)=>b[1]-a[1])[0];
 const studySignals=['lecture','tutorial','course','notes','assignment','problem','practice','algorithm','documentation','docs','textbook','exam','revision','explanation','learn','concept','chapter','solution','implementation'];
 const score=studySignals.reduce((n,w)=>n+(t.includes(w)?1:0),0)+(topics.length*1.5)+(/youtube|coursera|udemy|leetcode|geeksforgeeks|github|developer|docs.google|drive.google/.test(url)?1:0);
 const category=score>=2||topics.length>=1?'study':'other';
 let resourceType='link'; if (/youtube|youtu\.be/.test(url))resourceType='video'; else if (/leetcode|hackerrank|codeforces/.test(url))resourceType='practice'; else if (/github|gitlab|stackoverflow|developer\.|w3schools/.test(url))resourceType='reference'; else if (/\.pdf(?:$|[?#])/.test(url))resourceType='document'; else if (/docs\.google|drive\.google/.test(url))resourceType='document';
 return {category,subject:subject?.[1]?subject[0]:'General',topics,resourceType,confidence:Math.min(.97,.50+topics.length*.06+score*.015),summary:topics.length?`Study material about ${topics.join(', ')}.`:'Study-related browser activity.',deadlineText:null};
}
function parseJson(text){const cleaned=text.replace(/^```(?:json)?/i,'').replace(/```$/,'').trim();return JSON.parse(cleaned);}
async function geminiAnalyze(input){
 const key=process.env.GEMINI_API_KEY; if(!key) return null;
 const model=process.env.GEMINI_MODEL||'gemini-3.7-flash';
 const content=combined(input).slice(0,18000);
 const prompt=`You are a personal study-intelligence classifier. Analyze the user's own browser page context. Return ONLY valid JSON with keys: category (study|other), subject, topics (array of canonical topic names), subtopics (array), resourceType (video|document|reference|practice|link), studyRelevance (0..1), summary, likelyLearningGoal. Do not invent facts. Identify what the page is actually teaching/containing, not merely its website. Subject should be concise (e.g. Data Structures & Algorithms). Topic names should be specific (e.g. Dijkstra, Fourier Transform, Normalization).\n\nTitle: ${input.title||''}\nURL: ${input.url||''}\nHeadings: ${(input.headings||[]).join(' | ')}\nMetadata: ${(input.meta||[]).join(' | ')}\nPage text:\n${content}`;
 const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:0.1,responseMimeType:'application/json'}})});
 if(!r.ok) throw new Error(`Gemini analysis failed: ${r.status}`);
 const data=await r.json(); const text=data?.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join(''); if(!text) return null; return parseJson(text);
}
export async function analyze(input){
 const fallback=heuristic(input);
 let ai=null; try{ai=await geminiAnalyze(input)}catch(e){console.debug('Gemini unavailable, using local classifier:',e.message)}
 if(!ai) return {...fallback,isResourceCandidate:fallback.category==='study'&&fallback.topics.length>0};
 const topics=[...(ai.topics||[])].slice(0,8); const subject=ai.subject||fallback.subject; const category=ai.category==='study'?'study':'other';
 return {category,subject,topics,subtopics:[...(ai.subtopics||[])].slice(0,10),resourceType:ai.resourceType||fallback.resourceType,confidence:Number(ai.studyRelevance??fallback.confidence),summary:ai.summary||fallback.summary,likelyLearningGoal:ai.likelyLearningGoal||'',isResourceCandidate:category==='study'&&topics.length>0};
}
