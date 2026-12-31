import { randomBytes, createHash, randomUUID } from 'node:crypto';

// Local accounts only. Hosted identity and team provisioning remain host-managed.
export function createLocalTeam({ db, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_members (workspace_id TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('manager','buyer','viewer')), PRIMARY KEY(workspace_id,account_id));
    CREATE TABLE IF NOT EXISTS workspace_selection (account_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_invites (token_hash TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS team_events (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, actor TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL);
  `);
  const hash = token => createHash('sha256').update(token).digest('hex');
  const fail = message => { throw new Error(message); };
  function resolve(user, requested = null) {
    const selected = requested || db.prepare('SELECT workspace_id FROM workspace_selection WHERE account_id = ?').get(user.id)?.workspace_id || user.id;
    if (selected === user.id) return { id: user.id, role: 'manager', owner: true };
    const member = db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND account_id = ?').get(selected, user.id);
    return member ? { id: selected, role: member.role, owner: false } : { id: user.id, role: 'manager', owner: true };
  }
  function info(user, requested = null) {
    const current = resolve(user, requested);
    const workspaces = [{ id: user.id, name: `${user.name}'s workspace`, role: 'manager' }, ...db.prepare('SELECT m.workspace_id AS id, a.name, m.role FROM workspace_members m JOIN accounts a ON a.id = m.workspace_id WHERE m.account_id = ?').all(user.id).map(r => ({ ...r, name: `${r.name}'s workspace` }))];
    const owner = db.prepare('SELECT id, name, email FROM accounts WHERE id = ?').get(current.id);
    const members = [{ ...owner, role: 'manager', owner: true }, ...db.prepare('SELECT a.id, a.name, a.email, m.role FROM workspace_members m JOIN accounts a ON a.id = m.account_id WHERE m.workspace_id = ?').all(current.id)];
    const invitations = current.role === 'manager' ? db.prepare('SELECT token_hash AS id, email, role, expires_at FROM workspace_invites WHERE workspace_id = ? AND expires_at > ?').all(current.id, now()) : [];
    const events = db.prepare('SELECT actor, message, at FROM team_events WHERE workspace_id = ? ORDER BY at DESC LIMIT 50').all(current.id);
    return { current, workspaces, members, invitations, events };
  }
  function change(user, action, p, requested = null) {
    const current = resolve(user, requested);
    if (!p || typeof p !== 'object') fail('Invalid team request.');
    if (action === 'switch') {
      if (p.id !== user.id && !db.prepare('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND account_id = ?').get(p.id, user.id)) fail('Workspace is not available to this account.');
      db.prepare('INSERT OR REPLACE INTO workspace_selection VALUES (?,?)').run(user.id,p.id); return {};
    }
    if (action === 'accept') {
      if (typeof p.token !== 'string' || !/^[a-f0-9]{64}$/.test(p.token)) fail('Invalid invitation.');
      const invitation = db.prepare('SELECT * FROM workspace_invites WHERE token_hash = ? AND expires_at > ?').get(hash(p.token),now());
      if (!invitation || invitation.email !== user.email.toLowerCase()) fail('This invitation is expired or belongs to another email address.');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT OR IGNORE INTO workspace_members VALUES (?,?,?)').run(invitation.workspace_id,user.id,invitation.role);
        db.prepare('DELETE FROM workspace_invites WHERE token_hash = ?').run(hash(p.token));
        db.prepare('INSERT OR REPLACE INTO workspace_selection VALUES (?,?)').run(user.id,invitation.workspace_id);
        event(invitation.workspace_id,user.email,'Accepted workspace invitation'); db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return {};
    }
    if (current.role !== 'manager') fail('Only managers can manage members and invitations.');
    if (action === 'invite') {
      const email = String(p.email || '').trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid email address.');
      if (!['manager','buyer','viewer'].includes(p.role)) fail('Choose a valid role.');
      const owner = db.prepare('SELECT email FROM accounts WHERE id = ?').get(current.id);
      if (owner.email === email) fail('The workspace owner already has access.');
      if (db.prepare('SELECT count(*) AS n FROM workspace_invites WHERE workspace_id = ? AND expires_at > ?').get(current.id,now()).n >= 50) fail('Revoke an unused invitation before creating another.');
      const token = randomBytes(32).toString('hex');
      db.prepare('DELETE FROM workspace_invites WHERE workspace_id = ? AND email = ?').run(current.id,email);
      db.prepare('INSERT INTO workspace_invites VALUES (?,?,?,?,?)').run(hash(token),current.id,email,p.role,now()+7*86400000);
      event(current.id,user.email,`Invited ${email} as ${p.role}`); return { token };
    }
    if (action === 'revoke') {
      db.prepare('DELETE FROM workspace_invites WHERE workspace_id = ? AND token_hash = ?').run(current.id,p.id);
      event(current.id,user.email,'Revoked workspace invitation'); return {};
    }
    if (action === 'member') {
      if (p.id === current.id || p.id === user.id) fail('You cannot change your own access or the workspace owner.');
      if (!['manager','buyer','viewer','remove'].includes(p.role)) fail('Choose a valid role.');
      if (p.role === 'remove') db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND account_id = ?').run(current.id,p.id);
      else db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND account_id = ?').run(p.role,current.id,p.id);
      event(current.id,user.email,`Changed member ${p.id} access to ${p.role}`); return {};
    }
    fail('Unknown team action.');
  }
  function event(workspace, actor, message) { db.prepare('INSERT INTO team_events VALUES (?,?,?,?,?)').run(randomUUID(),workspace,actor,message,now()); }
  return { resolve, info, change };
}
