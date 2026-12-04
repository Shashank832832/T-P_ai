// Topic normalization (spec section 5): different resource titles that refer
// to the same underlying topic should converge on one topic record instead
// of creating "Dijkstra", "Dijkstra Algorithm", "Single Source Shortest
// Path" etc. as unrelated topics.
//
// Matching order: exact name/alias -> curated synonym dictionary -> token
// (Jaccard) similarity against existing topic names/aliases -> new topic.
//
// This is deliberately deterministic and free (no API calls) so it always
// runs, regardless of whether GEMINI_API_KEY is configured. A real
// embeddings-based similarity pass (spec: "using semantic similarity/
// embeddings when possible") would slot in as an additional check between
// steps 2 and 3 when a key is available — not implemented yet: this sandbox
// has no network access to generativelanguage.googleapis.com to test it
// against, so rather than ship untested embedding code, the deterministic
// path stays the only path for now. Flagging this honestly rather than
// pretending it's there.

const STOPWORDS = new Set(['the','a','an','of','and','or','in','on','for','to','with','using','explained','tutorial','algorithm','algorithms','vs','part','intro','introduction']);

// A starter set covering the DSA/DBMS/OS/CN/Signals vocabulary the existing
// classifier (ai.js TOPIC_RULES) already produces. Extend as new variant
// phrasings show up in real usage — this is not meant to be exhaustive.
const SYNONYM_GROUPS = {
  'Dijkstra': ['dijkstra', "dijkstra's algorithm", 'dijkstra algorithm', 'single source shortest path', 'shortest path algorithm', 'sssp', 'network delay time'],
  'Bellman-Ford': ['bellman-ford', 'bellman ford algorithm', 'negative weight shortest path'],
  'Minimum Spanning Tree': ['mst', 'minimum spanning tree', "prim's algorithm", "kruskal's algorithm", 'prim algorithm', 'kruskal algorithm'],
  'BFS': ['bfs', 'breadth first search', 'breadth-first search', 'level order traversal'],
  'DFS': ['dfs', 'depth first search', 'depth-first search'],
  'Graphs': ['graph theory', 'graphs', 'graph algorithms', 'graph traversal'],
  'Topological Sort': ['topological sort', 'topo sort', 'topological ordering'],
  'Dynamic Programming': ['dynamic programming', 'dp', 'memoization'],
  'Normalization': ['normalization', 'database normalization', '1nf', '2nf', '3nf', 'normal forms'],
  'BCNF': ['bcnf', 'boyce-codd normal form'],
  'Deadlocks': ['deadlock', 'deadlocks', 'deadlock prevention', 'deadlock avoidance', 'circular wait'],
  'CPU Scheduling': ['cpu scheduling', 'process scheduling', 'round robin scheduling', 'scheduling algorithms'],
  'Fourier Transform': ['fourier transform', 'fourier series', 'fft', 'fast fourier transform']
};

// Conservative English stemmer — just enough to collapse simple plural/verb
// variants ("Lists" vs "List", "Linked" vs "Link") without being aggressive
// enough to cause false merges between genuinely different topics. Not a
// real Porter stemmer; deliberately narrow.
function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 4 && /(?:[sxz]|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  return word;
}
function normalizeStr(s) {
  return String(s || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}
function tokens(s) {
  return new Set(normalizeStr(s).split(' ').filter(w => w.length > 1 && !STOPWORDS.has(w)).map(stem));
}
function jaccard(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}
function canonicalFromSynonyms(name) {
  const n = normalizeStr(name);
  for (const [canonical, variants] of Object.entries(SYNONYM_GROUPS)) {
    if (variants.some(v => n === normalizeStr(v) || n.includes(normalizeStr(v)))) return canonical;
  }
  return null;
}

const SIMILARITY_THRESHOLD = 0.5;

// Returns { name, matchedTopicId, matchedVia, newAlias?, similarity? }.
// Caller (pipeline.js's ensureTopic) is responsible for actually creating/
// updating the topic record — this function only decides identity.
export function resolveTopicName(db, candidateName) {
  const clean = String(candidateName || '').trim();
  if (!clean) return { name: null, matchedTopicId: null, matchedVia: null };

  let existing = (db.topics || []).find(t =>
    t.name.toLowerCase() === clean.toLowerCase() ||
    (t.aliases || []).some(a => a.toLowerCase() === clean.toLowerCase())
  );
  if (existing) return { name: existing.name, matchedTopicId: existing.id, matchedVia: 'exact_or_alias' };

  const canonical = canonicalFromSynonyms(clean);
  if (canonical) {
    existing = (db.topics || []).find(t => t.name.toLowerCase() === canonical.toLowerCase());
    if (existing) return { name: existing.name, matchedTopicId: existing.id, matchedVia: 'synonym', newAlias: clean };
    return { name: canonical, matchedTopicId: null, matchedVia: 'synonym_new', newAlias: clean !== canonical ? clean : undefined };
  }

  let best = null, bestScore = 0;
  for (const t of db.topics || []) {
    for (const c of [t.name, ...(t.aliases || [])]) {
      const score = jaccard(clean, c);
      if (score > bestScore) { bestScore = score; best = t; }
    }
  }
  if (best && bestScore >= SIMILARITY_THRESHOLD) {
    return { name: best.name, matchedTopicId: best.id, matchedVia: 'similarity', similarity: Math.round(bestScore * 100) / 100, newAlias: clean };
  }

  return { name: clean, matchedTopicId: null, matchedVia: 'new' };
}
