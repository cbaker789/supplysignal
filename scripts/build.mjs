import { readFile, mkdir, writeFile, cp } from 'node:fs/promises';
const assets = { html: await readFile('public/index.html', 'utf8'), css: await readFile('public/style.css', 'utf8'), js: await readFile('public/app.js', 'utf8'), core: await readFile('src/core.mjs', 'utf8') };
const sources = await Promise.all(['src/core.mjs', 'src/demo.mjs', 'src/assistant.mjs', 'src/worker.mjs'].map(p => readFile(p, 'utf8')));
const code = sources.map(s => s.replace(/^import .*?;\n/gm, '').replace(/^export default .*?;\n/gm, '').replace(/^export /gm, '')).join('\n');
await mkdir('dist/server', { recursive: true }); await mkdir('dist/.openai', { recursive: true });
await writeFile('dist/server/index.js', `const ASSETS = ${JSON.stringify(assets)};\n${code}\nexport default { fetch: handleRequest };\n`);
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
console.log('Built dependency-free Worker, application assets, and hosting manifest.');
