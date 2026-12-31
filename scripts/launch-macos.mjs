import { existsSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const project = fileURLToPath(new URL('../', import.meta.url));
process.chdir(project);
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535. Check .env.local.');
}
const url = `http://127.0.0.1:${port}`;

async function isReady() {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(1000) });
  } catch {
    return false;
  }
  if (!response.ok || !(await response.text()).includes('<title>SupplySignal')) {
    throw new Error(`Another application is using port ${port}. Set a different PORT in .env.local.`);
  }
  return true;
}

if (!await isReady()) {
  mkdirSync('.local', { recursive: true });
  const log = openSync('.local/server.log', 'a');
  let child;
  try {
    child = spawn(process.execPath, ['--title=SupplySignal', 'scripts/dev.mjs'], {
      cwd: project,
      env: { ...process.env, PORT: String(port) },
      detached: true,
      stdio: ['ignore', log, log],
    });
  } finally {
    closeSync(log);
  }
  let startupError;
  child.on('error', error => { startupError = error; });
  child.unref();
  try {
    let ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      await delay(500);
      if (startupError) throw startupError;
      if (child.exitCode !== null || child.signalCode !== null) break;
      if (await isReady()) { ready = true; break; }
    }
    if (!ready) throw new Error(`SupplySignal could not start. See ${project}.local/server.log for details.`);
  } catch (error) {
    child.kill();
    throw error;
  }
}
console.log(url);
