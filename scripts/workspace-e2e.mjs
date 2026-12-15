import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
// Runs the owner's real scenario with nothing mocked: this server, the built agent CLI,
// private tmux sessions, and a phone-sized browser. Requires the agent and web
// repositories beside this one with dependencies installed, plus tmux and Chromium.
const R = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL database');
const { Pool } = createRequire(import.meta.url)('pg');
const databaseSchema = 'rc_e2e_' + randomUUID().replaceAll('-', '');
const { chromium } = createRequire(R + '/remote-code-web/package.json')('@playwright/test');
const dir = mkdtempSync(join(tmpdir(), 'remote-code-e2e-'));
const API = 'http://127.0.0.1:39001', WEB = 'http://127.0.0.1:39173';
const env = { ...process.env, TMUX_TMPDIR: dir, REMOTE_CODE_CONFIG: dir + '/device.json' }; delete env.TMUX;
const children = [];
const start = (cmd, args, cwd, extra = {}) => { const c = spawn(cmd, args, { cwd, env: { ...env, ...extra } }); c.out = ''; for (const s of [c.stdout, c.stderr]) s.on('data', d => c.out += d); children.push(c); return c; };
const until = async (what, f, ms = 60000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } await sleep(100); } throw new Error('Timed out: ' + what + ' ' + (last ?? '')); };
const server = () => start('node', ['dist/main.js'], R + '/remote-code-server', { HOST: '127.0.0.1', PORT: '39001', DATABASE_URL: process.env.TEST_DATABASE_URL, DATABASE_SCHEMA: databaseSchema, DATABASE_POOL_MAX: '2', ALLOWED_ORIGINS: WEB });
const cli = (...a) => start('node', ['dist/cli.js', ...a], R + '/remote-code-agent', { LC_ALL: 'C' });
const tmux = (...a) => execFileSync('tmux', ['-u', ...a], { env, encoding: 'utf8' }).trim();
const step = m => console.log('✔', m);
let browser;
try {
  let api = server(); await until('server', async () => (await fetch(API + '/health')).ok); step('server starts with a new PostgreSQL schema');
  start('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '39173', '--strictPort'], R + '/remote-code-web', { VITE_API_URL: API });
  await until('web', async () => (await fetch(WEB)).ok);
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}); const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); page.setDefaultTimeout(15000);
  await page.goto(WEB); await page.getByRole('link', { name: 'Sign in' }).first().click(); await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('e2e@example.com'); await page.getByLabel('Password', { exact: true }).fill('a disposable password'); await page.getByRole('button', { name: /Create account/ }).click();
  const pairing = cli('pair', '--server', API); const code = (await until('code', () => pairing.out.match(/Pairing code: (\w+)/)))[1];
  await page.getByRole('textbox', { name: 'Code from your computer' }).fill(code); await page.getByRole('textbox', { name: /Name this computer/ }).fill('Studio'); await page.getByRole('button', { name: 'Connect computer' }).click();
  await until('paired', () => /Paired /.test(pairing.out)); await page.getByText('Connected Studio.').waitFor(); step('computer connected and named from the phone-sized browser');
  const computers = page.getByRole('button', { name: 'Computers', exact: true }), entry = page.getByRole('listitem').filter({ hasText: /Studio|Office desk/ });
  await entry.getByText('Has not connected yet').waitFor(); const online = cli('online'); await entry.getByText('Online. Not sharing anything').waitFor();
  await page.getByRole('button', { name: 'Rename Studio' }).click(); await page.getByRole('textbox', { name: 'Computer name' }).fill('Office desk'); await page.getByRole('button', { name: 'Save' }).click(); await page.getByText('Renamed to Office desk.').waitFor();
  online.kill('SIGINT'); await entry.getByText('Last online just now').waitFor(); step('computer seen online without sharing, renamed, and seen going offline');
  tmux('new-session', '-d', '-s', 'claude', 'cat'); tmux('select-pane', '-t', 'claude', '-T', 'Refactor the relay '.repeat(15)); tmux('new-session', '-d', '-s', 'codex', 'cat');
  const panes = tmux('list-panes', '-a', '-F', '#{session_name} #{pane_id}').split('\n').map(l => l.split(' ')); const id = Object.fromEntries(panes);
  const a = cli('share', '--pane', id.claude, '--interactive'), b = cli('share', '--pane', id.codex, '--interactive');
  const claude = page.getByRole('button', { name: /claude:/ }), codex = page.getByRole('button', { name: /codex:/ });
  await page.getByRole('button', { name: 'Home', exact: true }).click(); await claude.waitFor(); await codex.waitFor(); step('two sessions shared at once, one with a very long title, in a C locale');
  const output = page.getByLabel('Terminal output'), box = page.getByRole('textbox', { name: 'Message to terminal' }), sendB = page.getByRole('button', { name: 'Send', exact: true });
  // A phone shows either the list or one session.
  const back = page.getByRole('button', { name: 'Back to shared list' }), home = async () => { if (await back.isVisible()) await back.click(); };
  const status = text => page.getByText(text).filter({ visible: true }).first();
  const open = async btn => { await home(); await btn.click(); await output.waitFor(); };
  const say = async (btn, text) => { await open(btn); await until('enabled', () => box.isEnabled()); await box.fill(text); await sendB.click(); await until('echo ' + text, async () => (await output.textContent()).includes(text)); };
  await say(claude, 'yes, continue ✓'); await say(codex, 'run the tests');
  assert.ok(tmux('capture-pane', '-p', '-t', id.claude).includes('yes, continue ✓')); assert.ok(!tmux('capture-pane', '-p', '-t', id.codex).includes('continue')); step('each follow-up reached only its own terminal and echoed back');
  await open(codex); await status(/Live$/).waitFor(); await output.click(); const typed = 'typed key by key, quickly and without pauses'; await page.keyboard.type(typed); await page.keyboard.press('Enter');
  await until('typed text', () => tmux('capture-pane', '-p', '-t', id.codex).split(typed).length > 2); step('direct typing arrived complete and in order'); await home();
  api.kill('SIGKILL'); await status(/^Connection lost, reconnecting/).waitFor(); await sleep(1000); api = server();
  await status(/^(Connected|Live)$/).waitFor({ timeout: 40000 }); await home(); await claude.waitFor({ timeout: 40000 }); await codex.waitFor({ timeout: 40000 }); await say(codex, 'after restart'); step('server crash and restart: phone and both sessions recovered by themselves');
  await home(); api.kill('SIGSTOP'); const t0 = Date.now(); await status(/^Connection lost, reconnecting/).waitFor({ timeout: 45000 }); const seconds = Math.round((Date.now() - t0) / 1000);
  await until('agents notice', () => [a, b].every(c => (c.out.match(/Disconnected/g) ?? []).length >= 2), 45000); api.kill('SIGCONT');
  await claude.waitFor({ timeout: 60000 }); await codex.waitFor({ timeout: 60000 }); await say(claude, 'after dead link'); step(`silent dead link: noticed in ${seconds}s and recovered by itself`);
  b.kill('SIGINT'); await until('b exits', () => b.exitCode !== null, 8000); await home(); await until('codex gone', async () => await codex.count() === 0); await say(claude, 'still here'); assert.equal(tmux('list-panes', '-t', 'codex', '-F', '#{pane_current_command}'), 'cat'); step('stopping one share leaves the other live and the program running');
  await home(); await claude.getByText('Terminal on Office desk').waitFor(); await computers.click(); await entry.getByText('Online. Sharing 1 thing').waitFor(); await page.getByRole('button', { name: 'Disconnect Office desk' }).click();
  const del = page.waitForResponse(r => r.request().method() === 'DELETE'); await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); const revoked = (await del).status();
  await until('agent stops', () => a.exitCode !== null, 10000); assert.equal(revoked, 204); assert.match(a.out, /Workstation revoked/); await until('list empty', async () => await entry.count() === 0); step('revoking from the phone cuts the agent off immediately');
  console.log('END-TO-END PASSED');
} catch (e) { console.log('FAILED', e); for (const c of children) console.log('---', c.spawnargs.slice(0, 5).join(' '), c.exitCode, '\n' + c.out.slice(-800)); process.exitCode = 1; }
finally {
  await browser?.close();
  try { tmux('kill-server'); } catch {}
  for (const c of children) { c.kill('SIGCONT'); c.kill('SIGTERM'); }
  await sleep(1500);
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  await Promise.all(children.filter(c => c.exitCode === null && c.signalCode === null).map(c => new Promise(resolve => c.once('exit', resolve))));
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  try { await pool.query(`DROP SCHEMA IF EXISTS "${databaseSchema}" CASCADE`); }
  catch (error) { console.error('Failed to remove the test schema:', error); process.exitCode = 1; }
  finally { await pool.end(); rmSync(dir, { recursive: true, force: true }); }
}
