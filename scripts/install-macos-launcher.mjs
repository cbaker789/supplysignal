import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

if (process.platform !== 'darwin') {
  console.error('The desktop launcher requires macOS. Use npm run dev on this platform.');
  process.exit(1);
}

const project = fileURLToPath(new URL('../', import.meta.url));
const app = join(homedir(), 'Desktop', 'SupplySignal.app');
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const command = `cd ${shellQuote(project)} && ${shellQuote(process.execPath)} scripts/launch-macos.mjs`;
const source = `try
  set appURL to do shell script ${JSON.stringify(command)}
  open location appURL
on error errorMessage
  display alert "SupplySignal could not start" message errorMessage as critical
end try
`;

const temporary = await mkdtemp(join(tmpdir(), 'supplysignal-launcher-'));
try {
  const script = join(temporary, 'launcher.applescript');
  await writeFile(script, source);
  execFileSync('/usr/bin/osacompile', ['-o', app, script], { stdio: 'inherit' });
  console.log(`Created ${app}\nDouble-click it to open SupplySignal, or drag it into your Dock.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
