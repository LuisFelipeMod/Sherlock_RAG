import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { decodeJwt } from 'jose';
import { createApp } from './server.js';
import { openStore } from './store.js';

const key = () => randomBytes(32).toString('base64url');
const chatgptCallback = 'https://chatgpt.com/connector_platform_oauth_redirect';
const geminiCallback = 'https://oauth-redirect.googleusercontent.com/r/sherlock-test';
const authorizationPath = '/oauth/authorize';
const tokenPath = '/oauth/token';

function signingConfig() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    signingKeys: JSON.stringify({ keys: [{ ...privateKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }] }),
    cookieKey: key(),
  };
}

test('exige chaves persistentes e uma origem pública para configurar o provedor OAuth', () => {
  const options = { adminToken: key(), mcpTokens: [key()], publicOrigin: 'https://sherlock.example' };
  assert.throws(() => createApp(null, { ...options, mcpOAuthConfig: { cookieKey: key() } }), /RAG_MCP_OAUTH_JWKS/);
  assert.throws(() => createApp(null, {
    ...options, mcpOAuthConfig: { cookieKey: key(), signingKeys: '[invalid' },
  }), /RAG_MCP_OAUTH_JWKS/);
  assert.throws(() => createApp(null, {
    ...options, publicOrigin: undefined, mcpOAuthConfig: { cookieKey: key(), signingKeys: '{}' },
  }), /RAG_PUBLIC_ORIGIN/);
});

test('Sherlock limita os escopos pela chave do painel e preserva as chaves do Codex', async () => {
  const [adminToken, masterToken, extraAdminToken, mcpToken, mcpWriteToken] = Array.from({ length: 5 }, key);
  const directory = mkdtempSync(join(tmpdir(), 'sherlock-oauth-'));
  const database = join(directory, 'test.sqlite');
  let store = openStore(database);
  const http = createServer();
  const clients = [];
  try {
    const note = store.save({ title: 'Nota OAuth', category: 'projeto', body: 'Projeto de logística.', source: '' });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const host = `127.0.0.1:${http.address().port}`;
    const base = `http://${host}`;
    const origin = `https://${host}`;
    const resource = `${origin}/mcp-oauth`;
    const options = {
      adminToken, masterToken, extraAdminTokens: [extraAdminToken], mcpTokens: [mcpToken], mcpWriteTokens: [mcpWriteToken],
      publicOrigin: origin, mcpOAuthConfig: signingConfig(),
    };
    let app = createApp(store, options);
    http.on('request', app);

    const auth = (token) => ({ Authorization: `Bearer ${token}` });
    const request = (path, options) => fetch(base + path, { redirect: 'manual', ...options });
    const form = (body) => new URLSearchParams(body);
    const postJson = (path, body) => request(path, {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    });
    function makeBrowser() {
      const jar = new Map();
      return async (path, { headers, ...options } = {}) => {
        const target = new URL(path, origin);
        assert.equal(target.origin, origin);
        const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
        const response = await request(target.pathname + target.search, { ...options, headers: { ...headers, Cookie: cookie } });
        for (const line of response.headers.getSetCookie()) {
          const pair = line.split(';')[0];
          const index = pair.indexOf('=');
          jar.set(pair.slice(0, index), pair.slice(index + 1));
        }
        return response;
      };
    }

    const metadataPath = '/.well-known/oauth-protected-resource/mcp-oauth';
    const missing = await request('/mcp-oauth', { method: 'POST' });
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get('www-authenticate'), `Bearer resource_metadata="${origin}${metadataPath}", scope="memoria:read memoria:write"`);
    const metadata = await (await request(metadataPath)).json();
    assert.deepEqual(metadata.authorization_servers, [origin]);
    assert.equal(metadata.resource, resource);
    assert.deepEqual(metadata.scopes_supported, ['memoria:read', 'memoria:write']);
    const discovery = await (await request('/.well-known/oauth-authorization-server')).json();
    assert.equal(discovery.issuer, origin);
    assert.equal(discovery.authorization_endpoint, origin + authorizationPath);
    assert.equal(discovery.token_endpoint, origin + tokenPath);
    assert.equal(discovery.registration_endpoint, origin + '/oauth/register');
    assert.deepEqual(discovery.code_challenge_methods_supported, ['S256']);
    assert.ok(discovery.scopes_supported.includes('memoria:read'));
    assert.equal(discovery.authorization_response_iss_parameter_supported, true);
    const { keys } = await (await request('/oauth/jwks')).json();
    assert.deepEqual(keys.map(({ kid }) => kid), ['test-key']);
    assert.equal(keys[0].d, undefined);

    async function register(redirectUri, method) {
      const response = await postJson('/oauth/register', {
        redirect_uris: [redirectUri], token_endpoint_auth_method: method, client_name: '<untrusted>',
      });
      assert.equal(response.status, 201);
      return response.json();
    }
    const invalid = await postJson('/oauth/register', { redirect_uris: ['https://chatgpt.com.example/connector/oauth/test'] });
    assert.equal(invalid.status, 400);
    const chatgpt = await register(chatgptCallback, 'none');
    const gemini = await register(geminiCallback, 'client_secret_post');
    assert.equal(chatgpt.client_name, 'ChatGPT');
    assert.equal(gemini.client_name, 'Gemini');

    const start = (client, redirectUri, verifier, scope = 'openid offline_access memoria:read memoria:write') => authorizationPath + '?' + form({
      client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code',
      resource, state: 'state', scope,
      ...(verifier && { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }),
    });
    const withoutPkce = await request(start(chatgpt, chatgptCallback));
    assert.equal(new URL(withoutPkce.headers.get('location')).searchParams.get('error'), 'invalid_request');
    const unexpectedCallback = await request(start(chatgpt, geminiCallback, key()));
    assert.equal(unexpectedCallback.status, 400);
    assert.equal(unexpectedCallback.headers.get('location'), null);
    const wrongResource = new URL(start(chatgpt, chatgptCallback, key()), origin);
    wrongResource.searchParams.set('resource', origin + '/mcp');
    const wrongAudience = await request(wrongResource.pathname + wrongResource.search);
    assert.equal(new URL(wrongAudience.headers.get('location')).searchParams.get('error'), 'invalid_target');

    async function approve(client, redirectUri, { browser = makeBrowser(), panelKey = adminToken, full = false, scope, testOwner = false } = {}) {
      const verifier = key();
      const redirect = await browser(start(client, redirectUri, verifier, scope));
      assert.equal(redirect.status, 303);
      const interaction = redirect.headers.get('location');
      const page = await browser(interaction);
      assert.equal(page.headers.get('cross-origin-opener-policy'), null);
      assert.match(await page.text(), new RegExp(`Autorizar ${client.client_name}`));
      const submit = (actionOrigin = origin, decision = full ? 'approve-write' : 'approve') => browser(interaction, {
        method: 'POST', body: form({ decision }), headers: { Origin: actionOrigin },
      });
      if (testOwner) {
        assert.equal((await submit()).status, 403);
        assert.equal((await browser('/api/session', { method: 'POST', headers: auth(extraAdminToken) })).status, 204);
        assert.equal((await submit()).status, 403);
      }
      assert.equal((await browser('/api/session', { method: 'POST', headers: auth(panelKey) })).status, 204);
      const refreshedPage = await (await browser(interaction)).text();
      if (full) assert.match(refreshedPage, /Autorizar acesso completo/);
      if (testOwner) {
        assert.doesNotMatch(refreshedPage, /Autorizar acesso completo/);
        assert.equal((await submit('https://outro.example')).status, 403);
        assert.equal((await submit(origin, 'approve-write')).status, 403);
      }
      const approval = await submit();
      assert.equal(approval.status, 303);
      const resume = await browser(approval.headers.get('location'));
      assert.equal(resume.status, 303);
      const callback = new URL(resume.headers.get('location'));
      assert.equal(callback.origin + callback.pathname, redirectUri);
      assert.equal(callback.searchParams.get('state'), 'state');
      assert.equal(callback.searchParams.get('iss'), origin);
      const code = callback.searchParams.get('code');
      assert.ok(code);
      return { code, verifier };
    }
    const chatgptAuthorization = await approve(chatgpt, chatgptCallback, { testOwner: true });
    const geminiAuthorization = await approve(gemini, geminiCallback);
    const masterBrowser = makeBrowser();
    const masterAuthorization = await approve(chatgpt, chatgptCallback, { browser: masterBrowser, panelKey: masterToken, full: true });
    const downgradedAuthorization = await approve(chatgpt, chatgptCallback, { browser: masterBrowser });
    const clientCredentials = (client) => ({
      client_id: client.client_id, ...(client.client_secret && { client_secret: client.client_secret }),
    });
    const exchange = (client, redirectUri, { code, verifier }, sendResource = true) => request(tokenPath, {
      method: 'POST', body: form({
        grant_type: 'authorization_code', code, code_verifier: verifier,
        redirect_uri: redirectUri, ...(sendResource && { resource }), ...clientCredentials(client),
      }),
    });
    assert.equal((await exchange(chatgpt, chatgptCallback, { ...chatgptAuthorization, verifier: key() })).status, 400);
    const chatgptTokens = await (await exchange(chatgpt, chatgptCallback, chatgptAuthorization)).json();
    const geminiTokens = await (await exchange(gemini, geminiCallback, geminiAuthorization)).json();
    const masterTokens = await (await exchange(chatgpt, chatgptCallback, masterAuthorization)).json();
    const downgradedTokens = await (await exchange(chatgpt, chatgptCallback, downgradedAuthorization)).json();
    assert.ok(chatgptTokens.refresh_token && geminiTokens.refresh_token);
    assert.equal(decodeJwt(downgradedTokens.access_token).scope, 'memoria:read');
    assert.deepEqual(decodeJwt(masterTokens.access_token).scope.split(' ').sort(), ['memoria:read', 'memoria:write']);
    const claims = decodeJwt(geminiTokens.access_token);
    assert.equal(claims.aud, resource);
    assert.equal(claims.scope, 'memoria:read');
    assert.equal(claims.iss, origin);
    assert.equal(claims.sub, 'sherlock-owner');
    assert.equal(claims.exp - claims.iat, 300);

    const cli = { client_id: 'sherlock-gemini-cli', client_name: 'Gemini CLI' };
    const cliCallback = 'http://localhost:54173/oauth/callback';
    const cliAuthorization = await approve(cli, cliCallback, { panelKey: masterToken, scope: 'memoria:read' });
    const cliTokens = await (await exchange(cli, cliCallback, cliAuthorization, false)).json();
    assert.equal(decodeJwt(cliTokens.access_token).scope, 'memoria:read');

    for (const token of [mcpToken, mcpWriteToken, adminToken, masterToken, chatgptTokens.id_token]) {
      assert.equal((await request('/mcp-oauth', { headers: auth(token) })).status, 401);
    }
    assert.equal((await request('/mcp', { headers: auth(geminiTokens.access_token) })).status, 401);
    assert.equal((await request('/api/notes', { headers: auth(geminiTokens.access_token) })).status, 401);

    async function connect(path, token) {
      const client = new Client({ name: 'teste-mcp', version: '1.0.0' });
      clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(path, base), { requestInit: { headers: auth(token) } }));
      return client;
    }
    const readonly = await connect('/mcp-oauth', chatgptTokens.access_token);
    const { tools } = await readonly.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), ['buscar_memoria', 'ler_memoria', 'listar_memorias']);
    assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && tool._meta.securitySchemes[0].scopes[0] === 'memoria:read'));
    assert.equal((await readonly.callTool({ name: 'criar_memoria', arguments: {} })).isError, true);
    const writer = await connect('/mcp', mcpWriteToken);
    const master = await connect('/mcp-oauth', masterTokens.access_token);
    const masterTools = (await master.listTools()).tools;
    const writeTool = masterTools.find(({ name }) => name === 'criar_memoria');
    assert.deepEqual(writeTool._meta.securitySchemes, [{ type: 'oauth2', scopes: ['memoria:read', 'memoria:write'] }]);
    assert.deepEqual(masterTools.map(({ name }) => name).sort(), (await writer.listTools()).tools.map(({ name }) => name).sort());
    const oauthCreated = await master.callTool({
      name: 'criar_memoria', arguments: { title: 'Criada via OAuth', category: 'outro', body: 'Nota de teste.' },
    });
    assert.equal(oauthCreated.isError ?? false, false);
    const created = await writer.callTool({
      name: 'criar_memoria', arguments: { title: 'Criada no Codex', category: 'outro', body: 'Nota de teste.' },
    });
    assert.equal(created.isError ?? false, false);

    http.off('request', app);
    store.close();
    store = openStore(database);
    app = createApp(store, options);
    http.on('request', app);
    const refreshGemini = (scope) => request(tokenPath, {
      method: 'POST', body: form({
        grant_type: 'refresh_token', refresh_token: geminiTokens.refresh_token, ...(scope && { scope }),
        resource, ...clientCredentials(gemini),
      }),
    });
    const attemptedUpgrade = await refreshGemini('memoria:read memoria:write');
    assert.equal(attemptedUpgrade.status, 400);
    assert.equal((await attemptedUpgrade.json()).error, 'invalid_scope');
    const refreshed = await refreshGemini();
    assert.equal(refreshed.status, 200);
    const fresh = await refreshed.json();
    assert.equal(decodeJwt(fresh.access_token).scope, 'memoria:read');
    assert.notEqual(fresh.refresh_token, geminiTokens.refresh_token);
    const reader = await connect('/mcp-oauth', fresh.access_token);
    const result = await reader.callTool({ name: 'ler_memoria', arguments: { id: note.id } });
    assert.equal(JSON.parse(result.content[0].text).title, note.title);
    const revoked = await request('/oauth/revoke', {
      method: 'POST', body: form({ token: fresh.refresh_token, ...clientCredentials(gemini) }),
    });
    assert.equal(revoked.status, 200);
    assert.equal((await request('/mcp-oauth', { headers: auth(fresh.access_token) })).status, 401);
    assert.equal((await exchange(chatgpt, chatgptCallback, chatgptAuthorization)).status, 400);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    if (http.listening) await new Promise((resolve) => http.close(resolve));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
