import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('a PWA usa a rede para o painel e guarda somente arquivos públicos do fallback', async () => {
  const origin = 'https://sherlock.example';
  const fallback = new Response('Tela offline');
  const listeners = new Map();
  const installed = [];
  const removed = [];
  const fetched = [];
  let connected = true;
  let claimed = false;

  const worker = await readFile(new URL('./public/sw.js', import.meta.url), 'utf8');
  runInNewContext(worker, {
    URL,
    Request: class extends Request {
      constructor(path, options) { super(new URL(path, origin), options); }
    },
    self: {
      location: { origin },
      clients: { claim: async () => { claimed = true; } },
      addEventListener: (type, listener) => listeners.set(type, listener),
    },
    caches: {
      open: async () => ({ addAll: async (files) => installed.push(...files) }),
      keys: async () => ['sherlock-pwa-offline-v0', 'sherlock-pwa-offline-v1', 'sherlock-piper-v1'],
      delete: async (name) => removed.push(name),
      match: async (path, { cacheName }) => {
        assert.equal(cacheName, 'sherlock-pwa-offline-v1');
        return path === '/offline.html' ? fallback : undefined;
      },
    },
    fetch: async (request) => {
      fetched.push(request.url);
      if (!connected) throw new TypeError('Sem conexão');
      return new Response('Resposta da rede');
    },
  });

  async function dispatch(type, data = {}) {
    let completion;
    const complete = (promise) => { completion = promise; };
    listeners.get(type)({ ...data, waitUntil: complete, respondWith: complete });
    return completion;
  }
  const request = (path, mode = 'navigate', method = 'GET') =>
    dispatch('fetch', { request: { url: new URL(path, origin).href, mode, method } });

  await dispatch('install');
  assert.deepEqual(installed.map(({ url }) => new URL(url).pathname), [
    '/offline.html', '/offline.css', '/icons/sherlock-192.png',
  ]);
  assert.ok(installed.every(({ credentials, redirect }) => credentials === 'omit' && redirect === 'error'));
  await dispatch('activate');
  assert.deepEqual(removed, ['sherlock-pwa-offline-v0']);
  assert.equal(claimed, true);

  assert.equal(await (await request('/chat')).text(), 'Resposta da rede');
  connected = false;
  for (const route of ['/', '/chat', '/dispositivos', '/mcp-tools', '/documentos']) assert.equal(await request(route), fallback);
  for (const route of ['/api/session', '/api/export', '/mcp', '/auth/chatgpt/callback', 'https://example.com/chat']) {
    assert.equal(await request(route), undefined);
  }
  assert.equal(await request('/chat', 'navigate', 'POST'), undefined);
  assert.equal(await request('/chat', 'cors'), undefined);
  assert.deepEqual(fetched.map((url) => new URL(url).pathname), ['/chat', '/', '/chat', '/dispositivos', '/mcp-tools', '/documentos']);
});
