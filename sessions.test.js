import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { openStore } from './store.js';
import { createApp } from './server.js';
import { sessionExpiry } from './sessions.js';

test('três meses de calendário com expiração fixa e persistência no SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sherlock-sessao-'));
  const db = join(dir, 'teste.sqlite');
  let store = openStore(db);
  try {
    const now = Date.parse('2027-11-30T15:00:00Z');
    const expiry = Date.parse('2028-02-29T15:00:00Z');
    assert.equal(sessionExpiry(now), expiry);
    const { secret } = store.sessions.create('key', 'browser', now);
    store.close();
    store = openStore(db);
    assert.equal(store.sessions.find(secret, expiry - 1).expires_at, expiry);
    assert.equal(store.sessions.find(secret, expiry), undefined);
    assert.equal(store.sessions.list(expiry).length, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cada dispositivo tem chave identificável, cookie persistente e revogação individual', async () => {
  const [adminToken, extra, mcp] = Array.from({ length: 3 }, () => randomBytes(32).toString('base64url'));
  const store = openStore(':memory:');
  const http = createServer();
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    const options = { adminToken, mcpTokens: [mcp], port };
    const app = createApp(store, { ...options, extraAdminTokens: [extra] });
    http.on('request', app);
    const base = `http://127.0.0.1:${port}/api`;
    const call = (path, cookie, method = 'GET') => fetch(base + path, {
      method, headers: { Cookie: cookie, 'X-Sherlock-Panel': '1' },
    });
    const login = (token, cookie = '') => fetch(base + '/session', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, Cookie: cookie },
    });
    const enroll = async (key) => {
      const response = await login(key);
      assert.equal(response.status, 204);
      const header = response.headers.get('set-cookie');
      assert.match(header, /HttpOnly/);
      assert.match(header, /SameSite=Strict/i);
      const expires = Date.parse(/Expires=([^;]+)/.exec(header)[1]);
      assert.ok(Math.abs(expires - sessionExpiry(Date.now())) < 2000);
      return header.split(';')[0];
    };
    const a = await enroll(adminToken);
    const b = await enroll(adminToken);
    const c = await enroll(extra);
    assert.notEqual(a, b);
    assert.equal((await login(mcp)).status, 401);
    await login(adminToken, a);
    const devices = await (await call('/devices', a)).json();
    assert.equal(devices.length, 3);
    assert.equal(devices.filter((d) => d.current).length, 1);
    assert.ok(devices.some((d) => d.key.endsWith(extra.slice(-4))));
    assert.ok(!JSON.stringify(devices).includes(adminToken));
    const id = (await (await call('/devices', b)).json()).find((d) => d.current).id;
    assert.equal((await call('/devices/' + id, a, 'DELETE')).status, 204);
    assert.equal((await call('/notes', b)).status, 401);
    assert.equal((await call('/notes', a)).status, 200);
    http.removeListener('request', app);
    http.on('request', createApp(store, options));
    assert.equal((await call('/session', c)).status, 401);
    assert.equal((await call('/session', a)).status, 204);
    assert.equal((await call('/session', a, 'DELETE')).status, 204);
    assert.equal((await call('/notes', a)).status, 401);
  } finally {
    await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});
