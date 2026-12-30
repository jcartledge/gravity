// Replay check: does a change to the code change how the game plays?
//
//   npm run replay             compare the working tree with HEAD
//   npm run replay -- main     compare it with another commit or branch
//   npm run replay -- main halo vane                  only these scenarios
//   npm run replay -- main --ignore=score,juice       leave out fields that are meant to differ (see page.mjs)
//
// Builds both versions, plays the same seeded games on each in a headless browser (the autopilot flies,
// with scripted keys and hits), and compares them frame by frame. A pure refactor should match exactly.
// Random numbers and the clock are faked, and nothing is drawn or heard, so it can't judge looks or sound,
// only which sounds and messages were asked for. Drawing random numbers in a different order counts as a
// difference, even when a player couldn't tell.
//
// The other commit's games are kept in node_modules/.cache/replay, so only the first comparison with it plays them.
//
// Some scenarios also state what should be true (`expect`), checked on the working tree only: those hold even when
// the game is meant to change.
//
// Needs Playwright with a Chromium: `npm i --no-save playwright && npx playwright install chromium`.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { scenarios } from './scenarios.mjs';
import { install, run } from './page.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(import.meta.url)('playwright');
const args = process.argv.slice(2);
const ignore = args.filter((a) => a.startsWith('--ignore=')).flatMap((a) => a.slice(9).split(','));
const [ref = 'HEAD', ...only] = args.filter((a) => !a.startsWith('--'));
const unknown = only.filter((n) => !scenarios.some((s) => s.name === n));
if (unknown.length) throw new Error(`No such scenario: ${unknown.join(', ')}. There are: ${scenarios.map((s) => s.name).join(', ')}`);
const list = scenarios.filter((s) => !only.length || only.includes(s.name));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const ORIGIN = 'http://replay.test';

/** three.js names every object with a random id: count instead, so making a mesh doesn't shift the game's own dice. */
const countIds = {
  name: 'count-ids',
  transform(code) {
    if (!code.includes('function generateUUID() {')) return null;
    return { code: code.replace('function generateUUID() {', "function generateUUID() { return 'id' + (globalThis.__ids = (globalThis.__ids ?? 0) + 1);"), map: null };
  },
};

async function bundle(from, to) {
  await build({ root: from, configFile: join(from, 'vite.config.ts'), logLevel: 'error', plugins: [countIds], build: { outDir: to, emptyOutDir: true, minify: false } });
  return to;
}

/** Played games of the other commit: one folder per commit and version of these tools (the latest only). */
const here = dirname(fileURLToPath(import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28 });
const sha = git('rev-parse', `${ref}^{commit}`).toString().trim();
const cacheRoot = join(root, 'node_modules/.cache/replay');
const tools = createHash('sha1');
for (const f of ['page.mjs', 'scenarios.mjs', 'replay.mjs']) tools.update(readFileSync(join(here, f)));
tools.update(readFileSync(join(root, 'package-lock.json')));
const cache = join(cacheRoot, `${sha}-${tools.digest('hex').slice(0, 10)}`);
mkdirSync(cache, { recursive: true });
for (const d of readdirSync(cacheRoot)) if (join(cacheRoot, d) !== cache) rmSync(join(cacheRoot, d), { recursive: true });

async function playBefore(browser, dist, scenario) {
  const file = join(cache, `${scenario.name}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const res = await play(browser, dist, scenario);
  writeFileSync(`${file}.part`, JSON.stringify(res));
  renameSync(`${file}.part`, file);
  return res;
}

async function play(browser, dist, scenario) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
    await page.route('**/*', (route) => {
      const path = normalize(new URL(route.request().url()).pathname);
      const file = join(dist, path === '/' ? 'index.html' : path);
      if (!existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ body: readFileSync(file), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
    });
    await page.addInitScript(install, scenario.seed);
    await page.goto(ORIGIN);
    const out = await page.evaluate(run, scenario);
    if (errors.length) throw new Error(errors[0]);
    return out;
  } finally {
    await context.close();
  }
}

/** The first frame where two runs part, and what's different in it. */
function compare(a, b) {
  const n = Math.max(a.frames.length, b.frames.length);
  for (let i = 0; i < n; i++) {
    if (a.frames[i] === b.frames[i]) continue;
    const x = JSON.parse(a.frames[i] ?? '{}'), y = JSON.parse(b.frames[i] ?? '{}');
    const diff = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]) && !ignore.includes(k));
    if (!diff.length) continue;
    // Long lists (the log): only from where they part.
    const show = (v, w) => {
      const from = Array.isArray(v) && Array.isArray(w) && v.length > 8 ? v.findIndex((e, j) => JSON.stringify(e) !== JSON.stringify(w[j])) : 0;
      const text = JSON.stringify(from > 0 ? v.slice(from) : v) ?? 'nothing';
      return (from > 0 ? '… ' : '') + (text.length > 160 ? `${text.slice(0, 160)}…` : text);
    };
    return { frame: i, diff: diff.map((k) => `${k}: ${show(x[k], y[k])} → ${show(y[k], x[k])}`) };
  }
  return null;
}

const tmp = mkdtempSync(join(tmpdir(), 'gravity-replay-'));
let failed = false;
try {
  const old = join(tmp, 'old');
  mkdirSync(old);
  const tar = git('archive', sha, 'src', 'index.html', 'vite.config.ts', 'tsconfig.json', 'package.json');
  execFileSync('tar', ['-x', '-C', old], { input: tar });
  symlinkSync(join(root, 'node_modules'), join(old, 'node_modules'));
  const before = await bundle(old, join(tmp, 'before'));
  const after = await bundle(root, join(tmp, 'after'));

  const browser = await chromium.launch();
  const seen = new Set();
  let all = [];
  try {
    const jobs = list.flatMap((s) => [{ s, dist: before }, { s, dist: after }]);
    const got = new Map();
    const worker = async () => {
      for (let j; (j = jobs.shift());) {
        const res = got.get(j.s) ?? {};
        got.set(j.s, res);
        try {
          res[j.dist] = await (j.dist === before ? playBefore : play)(browser, j.dist, j.s);
        } catch (e) {
          res[j.dist] = { error: e };
        }
        if (!res[before] || !res[after]) continue;
        const [a, b] = [res[before], res[after]];
        res[before] = res[after] = true; // done with: free the frames
        const err = a.error ?? b.error;
        if (err) {
          failed = true;
          console.log(`FAIL  ${j.s.name}: ${a.error ? 'before' : 'after'}: ${err.message}`);
          continue;
        }
        for (const m of b.called) seen.add(m);
        all = b.methods;
        if (b.failures.length) {
          failed = true;
          console.log(`FAIL  ${j.s.name}: ${b.failures.join('; ')}`);
        }
        const d = compare(a, b);
        if (d) {
          failed = true;
          console.log(`DIFF  ${j.s.name}: frame ${d.frame} of ${a.frames.length}\n        ${d.diff.join('\n        ')}`);
        } else console.log(`same  ${j.s.name}: ${a.frames.length} frames; ${b.summary}`);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, availableParallelism())) }, worker));
  } finally {
    await browser.close();
  }
  const missed = all.filter((m) => !seen.has(m));
  console.log(`\nGame methods never run: ${missed.length} of ${all.length}${missed.length ? ` (${missed.join(', ')})` : ''}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\nPlays differently from ${ref}, or a check failed.` : `\nPlays the same as ${ref}.`);
process.exitCode = failed ? 1 : 0;
