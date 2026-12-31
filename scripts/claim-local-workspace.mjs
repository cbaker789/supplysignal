import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Explicit filesystem-owner operation; never exposed through the HTTP API.
export function claimLocalWorkspace(db, email) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = db.prepare('SELECT id FROM accounts WHERE email = ?').get(String(email).trim().toLowerCase());
    if (!user) throw new Error('Create that account in the app first.');
    const source = db.prepare('SELECT owner_id FROM workspaces WHERE owner_id = ?').get('local-owner');
    const oldDocuments = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE owner_id = ?').get('local-owner').n;
    if (!source && !oldDocuments) throw new Error('There is no legacy local-owner workspace to move.');
    const target = db.prepare('SELECT revision, state_json FROM workspaces WHERE owner_id = ?').get(user.id);
    const targetDocuments = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE owner_id = ?').get(user.id).n;
    if (targetDocuments || (target && (target.revision !== 0 || JSON.parse(target.state_json).orders.length || JSON.parse(target.state_json).audit.length))) {
      throw new Error('The destination account already has workspace activity. No data was changed.');
    }
    if (source) {
      db.prepare('DELETE FROM workspaces WHERE owner_id = ?').run(user.id);
      db.prepare('UPDATE workspaces SET owner_id = ? WHERE owner_id = ?').run(user.id, 'local-owner');
    }
    db.prepare('UPDATE documents SET owner_id = ? WHERE owner_id = ?').run(user.id, 'local-owner');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const email = process.argv[2];
  const database = resolve('.local/supplysignal.sqlite');
  if (!email || !existsSync(database)) {
    console.error('From the project folder, run: node scripts/claim-local-workspace.mjs your-account@example.com');
    process.exitCode = 1;
  } else {
    const db = new DatabaseSync(database);
    try { claimLocalWorkspace(db, email); console.log('Existing local workspace moved to the account. Reload SupplySignal.'); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
    finally { db.close(); }
  }
}
