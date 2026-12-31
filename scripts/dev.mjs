import { acquireDataLock } from './data-lock.mjs';
import { createLocalTeam } from './local-team.mjs';
import { twilioVerify } from './sms.mjs';
import { generateLocal } from './ollama.mjs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFile, mkdir, writeFile, unlink, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLocalAuth } from './local-auth.mjs';
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
await import('./build.mjs');
const { default: worker } = await import('../dist/server/index.js');
const dataDirectory = resolve(process.env.SUPPLYSIGNAL_DATA_DIR || '.local');
const releaseDataLock = acquireDataLock(dataDirectory);
process.on('exit', releaseDataLock);
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => process.exit(0));
await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
await chmod(dataDirectory, 0o700);
await mkdir(resolve(dataDirectory, 'objects'), { recursive: true });
const db = new DatabaseSync(resolve(dataDirectory, 'supplysignal.sqlite'));
await chmod(resolve(dataDirectory, 'supplysignal.sqlite'), 0o600);
db.exec('PRAGMA journal_mode = WAL');
const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workspaces'").get();
if (!table) db.exec((await readFile('drizzle/0000_workspace.sql', 'utf8')).replaceAll('--> statement-breakpoint', ''));
const DB = { prepare(sql) { const statement = db.prepare(sql); let args = []; return { bind(...values) { args = values; return this; }, async first() { return statement.get(...args) || null; }, async all() { return { results: statement.all(...args) }; }, async run() { const r = statement.run(...args); return { meta: { changes: Number(r.changes) } }; } }; } };
const objectPath = key => resolve(resolve(dataDirectory, 'objects'), Buffer.from(key).toString('hex'));
const BUCKET = { async put(key, bytes) { await writeFile(objectPath(key), bytes); }, async get(key) { try { const b = await readFile(objectPath(key)); return { body: b, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; } catch { return null; } }, async delete(key) { try { await unlink(objectPath(key)); } catch (e) { if (e.code !== 'ENOENT') throw e; } } };
const port = Number(process.env.PORT || 4173);
const AUTH = createLocalAuth({ db, sms: twilioVerify(process.env), origin: `http://127.0.0.1:${port}`, mailDirectory: resolve(dataDirectory, 'mail') });
const TEAM = createLocalTeam({ db });
const server = createServer(async (req, res) => {
  try {
    const host = req.headers.host;
    if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host)) { res.writeHead(403); res.end('Invalid local host'); return; }
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 9 * 1024 * 1024) { res.writeHead(413); res.end('Upload too large'); return; } chunks.push(chunk); }
    const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(',') : v);
    headers.delete('oai-authenticated-user-id'); headers.delete('oai-authenticated-user-email');
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://${host}${req.url}`, { method: req.method, headers, ...(body ? { body, duplex: 'half' } : {}) });
    const response = await worker.fetch(request, { DB, BUCKET, AUTH, TEAM, generateLocal, LOCAL_MODE: true, EXTRACTOR_URL: process.env.EXTRACTOR_URL, EXTRACTOR_TOKEN: process.env.EXTRACTOR_TOKEN });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) { console.error(e.message); res.writeHead(500); res.end('Local application error'); }
});
server.on('error', error => { console.error(error.code === 'EPERM' ? 'This environment does not allow a local listening port. Run this project in your own terminal, or open the standalone browser demo.' : `Local server could not start: ${error.message}`); process.exitCode = 1; db.close(); });
server.listen(port, '127.0.0.1', () => console.log(`SupplySignal ready at http://127.0.0.1:${port}`));
