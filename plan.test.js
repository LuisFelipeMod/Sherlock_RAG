import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from './server.js';
import { openStore } from './store.js';

test('conecta o plano por dispositivo, consulta o catálogo e responde com o MCP via streaming', async () => {
  const adminToken = 'a'.repeat(43);
  const dir = mkdtempSync(join(tmpdir(), 'sherlock-plan-'));
  const db = join(dir, 'test.sqlite');
  let store = openStore(db);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const port = server.address().port;
    const base = 'http://127.0.0.1:' + port;
    let nonce;
    let rounds = 0;
    let exchange = 0;
    let revoked = false;
    const responses = [
      [{ type: 'function_call', namespace: 'sherlock', name: 'buscar_memoria', arguments: '{"query":"Python"}', call_id: 'call_demo' }],
      [{ type: 'message', content: [{ type: 'output_text', text: 'Projeto de teste.' }] }],
    ];
    store.save({ title: 'Teste', category: 'projeto', body: 'Projeto Python', source: 'Teste' });
    const options = {
      port, adminToken, mcpTokens: ['m'.repeat(43)],
      planConfig: {
        verify: async (token, client, expected) => {
          assert.equal(token, 'test-identity');
          assert.equal(client, 'oaiapp_test');
          assert.equal(expected, nonce);
          return { sub: 'demo', email: 'teste@example.com' };
        },
        fetchPlan: async (url, options) => {
          if (url.endsWith('/oauth/token')) {
            assert.equal(options.body.get('client_id'), 'oaiapp_test');
            if (exchange++ === 0) {
              assert.equal(options.body.get('redirect_uri'), base + '/auth/chatgpt/callback');
              assert.equal(options.body.get('grant_type'), 'authorization_code');
              return Response.json({ scope: 'resource.invoke chatgpt.tokens.use.direct', access_token: 'demo',
                refresh_token: 'refresh', expires_in: 1, id_token: 'test-identity' });
            }
            assert.equal(options.body.get('refresh_token'), 'refresh');
            return Response.json({ access_token: 'demo-renovado', refresh_token: 'refresh-atual', expires_in: 3600 });
          }
          if (url.endsWith('/oauth/revoke')) {
            assert.equal(options.body.get('token'), 'refresh-atual');
            revoked = true;
            return new Response('');
          }
          assert.equal(url, 'https://api.openai.com/v1/models');
          assert.equal(options.headers.Authorization, 'Bearer demo-renovado');
          return Response.json({ models: [{ visibility: 'list', slug: 'modelo', display_name: 'Modelo autorizado' }] }, {
            headers: {
              'x-codex-primary-window-minutes': '300',
              'x-codex-primary-used-percent': '12.5',
            },
          });
        },
      },
      fetchModel: async (_url, { body, headers }) => {
        const params = JSON.parse(body);
        assert.equal(headers.Authorization, 'Bearer demo-renovado');
        assert.equal(params.model, 'modelo');
        assert.equal(params.stream, true);
        assert.deepEqual(params.reasoning, { effort: 'high' });
        assert.equal(params.store, false);
        assert.equal(params.tools[0].name, 'sherlock');
        assert.ok(!('max_output_tokens' in params));
        if (rounds) assert.equal(JSON.parse(params.input.at(-1).output)[0].title, 'Teste');
        const event = { type: 'response.completed', response: { status: 'completed', output: responses[rounds++] } };
        return new Response('data: ' + JSON.stringify(event) + '\n\n', {
          headers: {
            'Content-Type': 'text/event-stream',
            'x-codex-primary-window-minutes': '10080',
            'x-codex-primary-used-percent': '31',
            'x-codex-secondary-window-minutes': '300',
            'x-codex-secondary-used-percent': '100',
          },
        });
      },
    };
    const app = createApp(store, options);
    server.on('request', app);
    async function login(browser = '') {
      const r = await fetch(base + '/api/session', { method: 'POST', headers: { Authorization: 'Bearer ' + adminToken, Cookie: browser } });
      return r.headers.get('set-cookie').split(';')[0];
    }
    let cookie = await login();
    function call(path, method = 'GET', data, session = cookie) {
      return fetch(base + '/api/chat' + path, { method, headers: {
        Cookie: session, 'Content-Type': 'application/json', 'X-Sherlock-Panel': '1',
      }, body: JSON.stringify(data) });
    }
    const { url } = await (await call('/plan/start', 'POST', {})).json();
    const params = new URL(url).searchParams;
    assert.equal(params.get('client_id'), 'dynamic_agent_client');
    assert.ok(params.get('code_challenge'));
    nonce = params.get('nonce');
    const state = params.get('state');
    const redirected = await fetch(base + '/auth/chatgpt/callback?' + new URLSearchParams({ state, code: 'test', client_id: 'oaiapp_test' }), { redirect: 'manual' });
    assert.equal(redirected.status, 303);
    const ticket = new URLSearchParams(new URL(redirected.headers.get('location')).hash.slice(1)).get('ticket');
    assert.equal((await call('/plan/finish', 'POST', { state, ticket })).status, 204);
    const other = await login();
    assert.equal((await (await call('/plan', 'GET', undefined, other)).json()).connected, false);
    const logout = await fetch(base + '/api/session', {
      method: 'DELETE', headers: { Cookie: cookie, 'X-Sherlock-Panel': '1' },
    });
    assert.equal(logout.status, 204);
    const browser = logout.headers.getSetCookie().find((header) => header.startsWith('sherlock-browser-'));
    assert.match(browser, /HttpOnly/);
    const remembered = browser.split(';')[0];
    const expired = cookie;
    assert.equal((await call('/plan')).status, 401);
    assert.equal((await call('/plan', 'GET', undefined, remembered)).status, 401);
    server.off('request', app);
    store.close();
    store = openStore(db);
    server.on('request', createApp(store, options));
    cookie = await login(remembered);
    assert.notEqual(cookie, expired);
    assert.equal((await call('/plan', 'GET', undefined, expired)).status, 401);
    assert.equal((await (await call('/plan')).json()).connected, true);
    const models = await call('/plan/models');
    assert.equal(models.headers.get('x-sherlock-plan-remaining-5h'), '87.5');
    assert.equal(models.headers.get('x-sherlock-plan-remaining-weekly'), null);
    assert.deepEqual(await models.json(), [{ id: 'chatgpt:modelo', label: 'Plano ChatGPT', model: 'Modelo autorizado' }]);
    const result = await call('', 'POST', { provider: 'chatgpt:modelo', effort: 'high', messages: [{ role: 'user', content: 'Quais projetos usam Python?' }] });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('x-sherlock-plan-remaining-5h'), '0');
    assert.equal(result.headers.get('x-sherlock-plan-remaining-weekly'), '69');
    assert.equal((await result.json()).sources[0].title, 'Teste');
    assert.equal((await call('/plan', 'DELETE')).status, 204);
    assert.ok(revoked);
    assert.equal((await (await call('/plan')).json()).connected, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
