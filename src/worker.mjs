import { AppError, emptyState, applyCommand, analyzeAll, exportCSV, text, documentReferenced } from './core.mjs';
import { demoState } from './demo.mjs';
import { quickAnswer, askAgent } from './assistant.mjs';
const MAX_UPLOAD = 8 * 1024 * 1024;
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS }); }
function secure(response) {
  const headers = new Headers(response.headers);
  headers.set('x-content-type-options', 'nosniff'); headers.set('referrer-policy', 'same-origin');
  headers.set('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'");
  return new Response(response.body, { status: response.status, headers });
}
async function bodyJSON(request, max = 1200000) {
  if (!request.headers.get('content-type')?.includes('application/json')) throw new AppError('Send JSON content.', 415);
  if (Number(request.headers.get('content-length')) > max) throw new AppError('Request is too large.', 413);
  const body = await request.text(); if (body.length > max) throw new AppError('Request is too large.', 413);
  try { return JSON.parse(body); } catch { throw new AppError('Invalid JSON request.'); }
}
async function loadWorkspace(env, owner) {
  let row = await env.DB.prepare('SELECT state_json, revision FROM workspaces WHERE owner_id = ?').bind(owner).first();
  if (!row) {
    await env.DB.prepare('INSERT INTO workspaces (owner_id, state_json, revision, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(owner_id) DO NOTHING').bind(owner, JSON.stringify(emptyState()), new Date().toISOString()).run();
    row = await env.DB.prepare('SELECT state_json, revision FROM workspaces WHERE owner_id = ?').bind(owner).first();
  }
  return { state: JSON.parse(row.state_json), revision: row.revision };
}
async function persist(env, owner, next, revision) {
  const encoded = JSON.stringify(next);
  if (new TextEncoder().encode(encoded).length > (env.LOCAL_MODE ? 12000000 : 1500000)) throw new AppError('This pilot workspace has reached its storage limit. Export your data and clear completed orders before adding more.');
  const result = await env.DB.prepare('UPDATE workspaces SET state_json = ?, revision = revision + 1, updated_at = ? WHERE owner_id = ? AND revision = ?').bind(encoded, new Date().toISOString(), owner, revision).run();
  if (result.meta.changes !== 1) throw new AppError('This workspace changed in another tab. Reload to get the latest version before saving.', 409);
  return revision + 1;
}
async function findDocument(env, owner, id) {
  const doc = await env.DB.prepare('SELECT * FROM documents WHERE id = ? AND owner_id = ?').bind(id, owner).first();
  if (!doc) throw new AppError('Document not found.', 404); return doc;
}
export async function handleRequest(request, env) {
  try { return secure(await routeRequest(request, env)); }
  catch (error) {
    if (!(error instanceof AppError)) console.error('SupplySignal request failed:', error.name);
    return secure(json({ error: error instanceof AppError ? error.message : 'Unable to complete this request. Please try again.' }, error.status || 500));
  }
}
async function routeRequest(request, env) {
  const url = new URL(request.url), path = url.pathname;
  if (path === '/health') return json({ ok: true, app: 'SupplySignal' });
  if (path === '/' && request.method === 'GET') return new Response(ASSETS.html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
  if (path === '/app.js' && request.method === 'GET') return new Response(ASSETS.js, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
  if (path === '/core.js' && request.method === 'GET') return new Response(ASSETS.core, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
  if (path === '/style.css' && request.method === 'GET') return new Response(ASSETS.css, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' } });
  if (!path.startsWith('/api/')) throw new AppError('Page not found.', 404);
  if (path.startsWith('/api/auth/')) {
    if (env.LOCAL_MODE && env.AUTH) return env.AUTH.handle(request);
    if (!env.LOCAL_MODE && path === '/api/auth/session' && request.method === 'GET') return json({ mode: 'hosted' });
    throw new AppError('Account management is not available in this hosting mode.', 503);
  }
  const localUser = env.LOCAL_MODE ? env.AUTH?.authenticate(request) : null;
  let owner = env.LOCAL_MODE ? localUser?.id : request.headers.get('oai-authenticated-user-id');
  if (!owner) throw new AppError('Sign in to access your workspace.', 401);
  if (!env.DB || !env.BUCKET) throw new AppError('Workspace storage is not configured.', 503);
  const actor = localUser?.email || request.headers.get('oai-authenticated-user-email') || 'Workspace owner';
  if (!['GET', 'HEAD'].includes(request.method)) {
    if (request.headers.get('origin') && request.headers.get('origin') !== url.origin) throw new AppError('Cross-origin changes are not allowed.', 403);
    if (request.headers.get('x-supplysignal') !== '1') throw new AppError('Missing application request header.', 403);
  }
  let workspace = { id: owner, role: 'manager', owner: true };
  if (env.LOCAL_MODE && env.TEAM) {
    const requestedWorkspace = request.headers.get('x-supplysignal-workspace') || url.searchParams.get('workspace');
    workspace = env.TEAM.resolve(localUser, requestedWorkspace);
    if (requestedWorkspace && requestedWorkspace !== workspace.id) throw new AppError('This workspace is no longer available to your account. Reload to switch workspaces.', 403);
    if (path === '/api/team') {
      if (request.method === 'GET') return json(env.TEAM.info(localUser, requestedWorkspace));
      if (request.method !== 'POST') throw new AppError('Method not allowed.', 405);
      const { action, payload } = await bodyJSON(request, 16000);
      try { return json({ ...env.TEAM.change(localUser, action, payload, requestedWorkspace), ...env.TEAM.info(localUser, ['switch','accept'].includes(action) ? null : requestedWorkspace) }); }
      catch (error) { throw new AppError(error.message, 400); }
    }
    owner = workspace.id;
  }
  if (workspace.role === 'viewer' && !['GET','HEAD'].includes(request.method) && path !== '/api/assistant') throw new AppError('Viewers have read-only workspace access.', 403);
  if (path === '/api/bootstrap' && request.method === 'GET') {
    const data = await loadWorkspace(env, owner);
    const documents = (await env.DB.prepare('SELECT id, filename, mime, size, created_at FROM documents WHERE owner_id = ? ORDER BY created_at DESC LIMIT 200').bind(owner).all()).results;
    return json({ ...data, orders: analyzeAll(data.state), documents, workspace, user: localUser || { email: actor }, capabilities: { team: Boolean(env.LOCAL_MODE && env.TEAM), assistant: Boolean(env.LOCAL_MODE && env.generateLocal), extraction: Boolean(env.EXTRACTOR_URL && env.EXTRACTOR_TOKEN), hosted: !env.LOCAL_MODE, accounts: Boolean(env.LOCAL_MODE && env.AUTH) } });
  }
  if (path === '/api/assistant' && request.method === 'POST') {
    const data = await bodyJSON(request, 16000);
    const question = typeof data?.question === 'string' && data.question.trim();
    if (!question || question.length > 800) throw new AppError('Ask a question in up to 800 characters.');
    const {state, revision} = await loadWorkspace(env, owner);
    if (data.revision !== revision) throw new AppError('Workspace changed. Reload before asking again.', 409);
    const orders = analyzeAll(state);
    if (env.LOCAL_MODE && env.generateLocal) {
      const history = Array.isArray(data.history) ? data.history.slice(-4)
        .filter(m => ['user','assistant'].includes(m?.role) && typeof m.content === 'string')
        .map(m => ({ role:m.role, content:m.content.slice(0,1200) })) : [];
      try { return json(await askAgent(orders, question, history, env.generateLocal)); }
      catch { /* Local model busy or offline. Label the deterministic result in the UI. */ }
    }
    return json(quickAnswer(orders, question));
  }
  if (path === '/api/command' && request.method === 'POST') {
    const { revision, command, payload } = await bodyJSON(request);
    if (!Number.isInteger(revision) || revision < 0) throw new AppError('A valid workspace revision is required.');
    if (workspace.role !== 'manager' && ['settings','clear','demo'].includes(command)) throw new AppError('Only managers can change workspace settings or clear data.', 403);
    if (workspace.role !== 'manager' && command === 'decision' && ['accept','close'].includes(payload?.action)) throw new AppError('A manager must approve or close this decision.', 403);
    if (workspace.role !== 'manager' && command === 'update' && payload?.status === 'resolved') throw new AppError('A manager must close this decision.', 403);
    const current = await loadWorkspace(env, owner);
    if (revision !== current.revision) throw new AppError('This workspace changed in another tab. Reload before saving.', 409);
    let next;
    if (command === 'demo') {
      if (current.state.orders.length) throw new AppError('Clear existing orders before loading sample data.');
      next = demoState();
    } else {
      if (command === 'confirmation' && payload?.confirmation?.sourceId) await findDocument(env, owner, payload.confirmation.sourceId);
      if (command === 'receipt' && payload?.sourceId) await findDocument(env, owner, payload.sourceId);
      next = applyCommand(current.state, command, payload, actor);
    }
    const newRevision = await persist(env, owner, next, revision);
    return json({ state: next, orders: analyzeAll(next), revision: newRevision });
  }
  if (path === '/api/export' && request.method === 'GET') {
    const { state } = await loadWorkspace(env, owner);
    return new Response('\uFEFF' + exportCSV(state), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="supplysignal_orders.csv"', 'cache-control': 'no-store' } });
  }
  if (path === '/api/documents' && request.method === 'POST') {
    if (Number(request.headers.get('content-length')) > MAX_UPLOAD + 10000) throw new AppError('Documents must be 8 MB or smaller.', 413);
    const form = await request.formData(), file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function' || !file.size || file.size > MAX_UPLOAD) throw new AppError('Choose a PDF, image, or text file up to 8 MB.');
    const allowed = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain', eml: 'text/plain' };
    const ext = file.name.split('.').at(-1).toLowerCase(), mime = allowed[ext];
    if (!mime) throw new AppError('Supported documents: PDF, PNG, JPG, TXT, EML.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if ((ext === 'pdf' && new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') || (mime === 'image/png' && (bytes[0] !== 137 || bytes[1] !== 80)) || (mime === 'image/jpeg' && (bytes[0] !== 255 || bytes[1] !== 216))) throw new AppError('The document content does not match its file extension.');
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM documents WHERE owner_id = ?').bind(owner).first();
    if (count.n >= 200) throw new AppError('This pilot workspace supports 200 documents. Delete an unused document first.');
    const id = crypto.randomUUID(), key = `${encodeURIComponent(owner)}/${id}`, filename = text(file.name.replace(/[\\/\x00-\x1f]/g, '_'), 180);
    await env.BUCKET.put(key, bytes, { httpMetadata: { contentType: mime } });
    try { await env.DB.prepare('INSERT INTO documents (id, owner_id, filename, mime, size, object_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, owner, filename, mime, file.size, key, new Date().toISOString()).run(); }
    catch (e) { await env.BUCKET.delete(key); throw e; }
    return json({ id, filename, mime, size: file.size }, 201);
  }
  const documentMatch = path.match(/^\/api\/documents\/([a-zA-Z0-9-]+)$/);
  if (documentMatch) {
    const doc = await findDocument(env, owner, documentMatch[1]);
    if (request.method === 'GET') {
      const object = await env.BUCKET.get(doc.object_key); if (!object) throw new AppError('Document file is unavailable.', 404);
      return new Response(object.body, { headers: { 'content-type': doc.mime, 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`, 'cache-control': 'private, no-store' } });
    }
    if (request.method === 'DELETE') {
      const { state } = await loadWorkspace(env, owner);
      if (documentReferenced(state, doc.id)) throw new AppError('This document is retained as evidence in an order, decision, or receipt and cannot be deleted.');
      await env.DB.prepare('DELETE FROM documents WHERE id = ? AND owner_id = ?').bind(doc.id, owner).run(); await env.BUCKET.delete(doc.object_key);
      return json({ ok: true });
    }
  }
  if (path === '/api/extract' && request.method === 'POST') {
    if (!env.EXTRACTOR_URL || !env.EXTRACTOR_TOKEN) throw new AppError('AI extraction is not connected. You can upload the source and enter confirmation details manually.', 503);
    const { id } = await bodyJSON(request); const doc = await findDocument(env, owner, id);
    const object = await env.BUCKET.get(doc.object_key); if (!object) throw new AppError('Document file is unavailable.', 404);
    const bytes = new Uint8Array(await object.arrayBuffer()); let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    let response;
    try { response = await fetch(env.EXTRACTOR_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.EXTRACTOR_TOKEN}` }, body: JSON.stringify({ filename: doc.filename, mime: doc.mime, data: btoa(binary) }), signal: AbortSignal.timeout(55000) }); }
    catch { throw new AppError('The extraction service could not be reached. Review this document manually or try again.', 502); }
    if (!response.ok) throw new AppError('The extraction service could not process this document. Review it manually or try again.', 502);
    let extracted; try { extracted = await response.json(); } catch { throw new AppError('The extraction service returned an invalid result.', 502); }
    if (!Array.isArray(extracted.lines) || extracted.lines.length > 200 || extracted.lines.some(l => !l || typeof l !== 'object')) throw new AppError('The extraction service returned an invalid result.', 502);
    return json({ lines: extracted.lines, warnings: Array.isArray(extracted.warnings) ? extracted.warnings.slice(0, 20).map(w => text(w, 500)) : [], sourceId: doc.id, sourceName: doc.filename });
  }
  throw new AppError('Endpoint not found.', 404);
}
export default { fetch: handleRequest };
