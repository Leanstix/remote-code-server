import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../src/settings.js';

test('SETTINGS defaults to a loopback listener and the local data directory', () => {
  for (const env of [{}, { HOST: '', PORT: ' ', DATABASE_PATH: '', ALLOWED_ORIGINS: '' }]) {
    assert.deepEqual(readSettings(env), { host: '127.0.0.1', port: 3001,
      databasePath: 'data/remote-code.sqlite', allowedOrigins: [], trustProxy: false });
  }
});

test('SETTINGS reads explicit values and ignores blank origins', () => {
  assert.deepEqual(readSettings({ HOST: '0.0.0.0', PORT: '8080', DATABASE_PATH: '/srv/state.sqlite',
    ALLOWED_ORIGINS: ' https://a.example, ,https://b.example ' }), { host: '0.0.0.0', port: 8080,
    databasePath: '/srv/state.sqlite', allowedOrigins: ['https://a.example', 'https://b.example'], trustProxy: false });
});

for (const port of ['abc', '-1', '65536', '80.5', 'NaN']) {
  test(`SETTINGS rejects port ${port}`, () => { assert.throws(() => readSettings({ PORT: port }), /PORT must be/); });
}
for (const port of ['0', '65535']) {
  test(`SETTINGS accepts boundary port ${port}`, () => { assert.equal(readSettings({ PORT: port }).port, Number(port)); });
}

for (const [value, expected] of [['loopback', ['loopback']], ['10.0.0.0/8, ::1', ['10.0.0.0/8', '::1']]] as const) {
  test(`SETTINGS accepts trusted proxy ${value}`, () => { assert.deepEqual(readSettings({ TRUST_PROXY: value }).trustProxy, expected); });
}
for (const value of ['true', '1', 'proxy.example', '10.0.0.0/33', '10.0.0.0/8/1', '::1/129', '-1']) {
  test(`SETTINGS rejects ambiguous trusted proxy ${value}`, () => { assert.throws(() => readSettings({ TRUST_PROXY: value }), /TRUST_PROXY must be/); });
}

async function start(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const exited = once(child, 'exit');
  const listening = new Promise<string>(resolve => child.stdout.on('data', chunk => {
    output += chunk;
    const origin = output.match(/listening at (\S+)/)?.[1];
    if (origin) resolve(origin);
  }));
  child.stderr.on('data', chunk => { output += chunk; });
  return { child, exited, listening, get output() { return output; } };
}

test('STARTUP creates a private database directory, serves requests, and exits cleanly on SIGTERM', { timeout: 20_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-start-'));
  const path = join(directory, 'new', 'nested', 'state.sqlite');
  const server = await start({ DATABASE_PATH: path, PORT: '0', HOST: '127.0.0.1' });
  try {
    const origin = await Promise.race([server.listening, server.exited.then(() => { throw new Error(server.output); })]);
    assert.equal((await fetch(origin + '/health')).status, 200);
    assert.ok((await stat(path)).isFile());
    if (process.platform !== 'win32') assert.equal((await stat(join(directory, 'new', 'nested'))).mode & 0o777, 0o700);
    server.child.kill('SIGTERM');
    const [code, signal] = await server.exited;
    if (process.platform !== 'win32') assert.deepEqual([code, signal], [0, null]);
  } finally { server.child.kill('SIGKILL'); await rm(directory, { recursive: true, force: true }); }
});

test('STARTUP reports invalid configuration without a stack trace', { timeout: 20_000 }, async () => {
  const server = await start({ PORT: 'invalid' });
  assert.equal((await server.exited)[0], 1);
  assert.match(server.output, /could not start\. PORT must be/);
  assert.doesNotMatch(server.output, /at .*\.ts:/);
});

test('STARTUP a port already in use exits with a readable reason', { timeout: 20_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-code-port-'));
  const first = await start({ DATABASE_PATH: join(directory, 'a.sqlite'), PORT: '0', HOST: '127.0.0.1' });
  try {
    const port = new URL(await first.listening).port;
    const second = await start({ DATABASE_PATH: join(directory, 'b.sqlite'), PORT: port, HOST: '127.0.0.1' });
    assert.equal((await second.exited)[0], 1);
    assert.match(second.output, /could not start\..*(EADDRINUSE|in use)/);
  } finally { first.child.kill('SIGKILL'); await first.exited; await rm(directory, { recursive: true, force: true }); }
});

test('STARTUP an unusable database path exits with a readable reason', { timeout: 20_000, skip: process.platform === 'win32' && 'POSIX path' }, async () => {
  const server = await start({ DATABASE_PATH: '/dev/null/state.sqlite', PORT: '0' });
  assert.equal((await server.exited)[0], 1);
  assert.match(server.output, /could not start\./);
});
