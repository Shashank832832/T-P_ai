import {readDb,writeDb,uid} from './store.js';
export async function seed() {
  const db=await readDb(); if(db.activities.length || db.tasks.length || db.topics.length) return;
  const topics=[
    ['Graphs',['BFS','DFS']],['BFS',[]],['DFS',[]],['Dijkstra',['BFS','DFS']],['Dynamic Programming',[]],
    ['Normalization',[]],['BCNF',['Normalization']],['Fourier Transform',[]],['Laplace Transform',[]]
  ].map(([name,prerequisites])=>({id:uid('topic'),name,prerequisites,mastery:0,lastStudied:null,resourceCount:0}));
  db.topics=topics;
  db.activities=[
    {id:uid('act'),source:'browser',title:'Graph BFS and DFS lecture',url:'https://youtube.com/',timestamp:new Date(Date.now()-86400000).toISOString(),durationMinutes:55,topics:['BFS','DFS'],category:'study'},
    {id:uid('act'),source:'browser',title:'Topological Sort tutorial',url:'https://leetcode.com/',timestamp:new Date(Date.now()-7200000).toISOString(),durationMinutes:35,topics:['Graphs'],category:'study'},
    {id:uid('act'),source:'manual',title:'Normalization notes',timestamp:new Date(Date.now()-172800000).toISOString(),durationMinutes:45,topics:['Normalization'],category:'study'}
  ];
  db.resources=[
    {id:uid('res'),source:'instagram',title:'Dijkstra explained',url:'https://example.com/dijkstra',receivedAt:new Date().toISOString(),topics:['Dijkstra'],type:'saved-resource'},
    {id:uid('res'),source:'whatsapp',title:'DBMS assignment PDF',url:'',receivedAt:new Date().toISOString(),topics:['Normalization','BCNF'],type:'attachment'},
    {id:uid('res'),source:'outlook',title:'DSP revision material',url:'',receivedAt:new Date().toISOString(),topics:['Fourier Transform','Laplace Transform'],type:'email'}
  ];
  db.tasks=[
    {id:uid('task'),title:'Complete DBMS assignment',deadline:new Date(Date.now()+2*86400000).toISOString(),estimatedMinutes:120,topics:['BCNF','Normalization'],completed:false,priority:'high',source:'whatsapp'},
    {id:uid('task'),title:'Prepare DSP revision',deadline:new Date(Date.now()+5*86400000).toISOString(),estimatedMinutes:150,topics:['Fourier Transform','Laplace Transform'],completed:false,priority:'medium',source:'outlook'}
  ];
  await writeDb(db);
}
