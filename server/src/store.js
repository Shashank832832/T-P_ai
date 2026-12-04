import fs from 'node:fs/promises';
import path from 'node:path';

// DATA_DIR lets tests (and anything else) point at an isolated directory
// instead of the real server/data — defaults to the existing behavior
// unchanged when unset.
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(process.cwd(), '../data');
const dbFile = path.join(dataDir, 'db.json');

const defaults = {
  activities: [], resources: [], tasks: [], sessions: [], topics: [],
  subjects: [], knowledgeStates: [], evidence: [], eventLog: [], user: null,
  settings: {
    studyHours: [{day:1,start:'19:00',end:'22:00'},{day:2,start:'19:00',end:'22:00'},{day:3,start:'19:00',end:'22:00'},{day:4,start:'19:00',end:'22:00'},{day:5,start:'19:00',end:'22:00'},{day:6,start:'16:00',end:'22:00'},{day:0,start:'10:00',end:'13:00'}]
  }
};

export async function readDb() {
  await fs.mkdir(dataDir, {recursive:true});
  try { return JSON.parse(await fs.readFile(dbFile,'utf8')); }
  catch { await fs.writeFile(dbFile, JSON.stringify(defaults,null,2)); return structuredClone(defaults); }
}
export async function writeDb(db) {
  await fs.mkdir(dataDir,{recursive:true});
  const temp = dbFile + '.tmp';
  await fs.writeFile(temp, JSON.stringify(db,null,2));
  await fs.rename(temp, dbFile);
  return db;
}
export function uid(prefix='id') { return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2,8)}`; }

// Serializes all db mutations through a single promise chain so the async
// pipeline worker and concurrent HTTP requests never read-modify-write the
// JSON file on top of each other (see spec section 25, "handle concurrent
// updates safely"). Every call re-reads from disk so it always sees the
// latest state produced by the previous link in the chain.
let chain = Promise.resolve();
export function withDb(mutator) {
  const run = chain.then(async () => {
    const db = await readDb();
    const result = await mutator(db);
    await writeDb(db);
    return result;
  });
  // Keep the chain alive even if this mutation throws, so later callers
  // aren't stuck behind a rejected promise forever.
  chain = run.then(() => undefined, () => undefined);
  return run;
}
