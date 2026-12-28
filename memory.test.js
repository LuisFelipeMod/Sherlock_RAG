import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from './server.js';
import { openStore } from './store.js';

const example = {
  title: 'Projeto demonstrativo',
  category: 'projeto',
  body: 'Automação de atendimento com Python e logística.',
  source: 'Nota de teste',
};

test('indexa, persiste e atualiza trechos em conjunto com a nota', () => {
  const directory = mkdtempSync(join(tmpdir(), 'memoria-test-'));
  const database = join(directory, 'test.sqlite');
  let store = openStore(database);
  try {
    const note = store.save(example);
    const long = store.save({ ...example, title: 'Outra nota', body: ('Automação longa. '.repeat(100)) + 'Ferramenta Nebulosa.' });
    store.close();
    store = openStore(database);
    assert.equal(store.search({ query: 'Quais projetos usam automacao Python?' })[0].id, note.id);
    assert.equal(store.search({ query: 'Nebulosa' })[0].id, long.id);
    assert.equal(store.search({ query: 'automacao', category: 'perfil' }).length, 0);
    assert.equal(store.search({ query: '(”*&' }).length, 0);
    const changed = store.save({ ...example, body: 'TypeScript para integração.' }, note.id, note.version);
    assert.equal(store.save(example, note.id, note.version), undefined);
    assert.equal(store.search({ query: 'Python' }).length, 0);
    assert.equal(store.search({ query: 'TypeScript' })[0].id, note.id);
    assert.equal(store.delete(note.id, changed.version), true);
    assert.equal(store.search({ query: 'TypeScript' }).length, 0);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('painel e cliente MCP usam a mesma base com chaves de acesso distintas', async () => {
  const key = () => randomBytes(32).toString('base64url');
  const [adminToken, mcpToken, mcpWriteToken] = [key(), key(), key()];
  const headers = (token) => ({ Authorization: `Bearer ${token}` });
  const store = openStore(':memory:');
  const http = createServer();
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, { adminToken, mcpTokens: [mcpToken], mcpWriteTokens: [mcpWriteToken], port }));
    const base = `http://127.0.0.1:${port}`;
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>Sherlock · Memória pessoal<\/title>/u);
    const toolsPage = await fetch(`${base}/mcp-tools`);
    assert.equal(toolsPage.status, 200);
    assert.match(await toolsPage.text(), /id="mcp-tools-view"/);
    assert.equal((await fetch(`${base}/api/mcp/tools`)).status, 401);
    assert.equal((await fetch(`${base}/api/notes`)).status, 401);
    assert.equal((await fetch(`${base}/api/notes`, { headers: headers(mcpToken) })).status, 401);
    assert.equal((await fetch(`${base}/api/notes`, { headers: headers(mcpWriteToken) })).status, 401);
    assert.equal((await fetch(`${base}/mcp`, { headers: headers(adminToken) })).status, 401);
    assert.equal((await fetch(`${base}/mcp-oauth`)).status, 404);
    assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource/mcp-oauth`)).status, 404);
    assert.equal((await fetch(`${base}/api/notes`, {
      headers: { ...headers(adminToken), Origin: 'https://outro.example' },
    })).status, 403);
    const response = await fetch(`${base}/api/notes`, {
      method: 'POST',
      headers: { ...headers(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify(example),
    });
    assert.equal(response.status, 201);
    const note = await response.json();
    const search = await fetch(`${base}/api/search`, {
      method: 'POST',
      headers: { ...headers(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'logística', category: 'projeto' }),
    });
    assert.equal(search.status, 200);
    assert.equal((await search.json())[0].id, note.id);
    const legacySearch = await fetch(`${base}/api/search`, { headers: headers(adminToken) });
    assert.equal(legacySearch.status, 405);
    assert.equal(legacySearch.headers.get('Allow'), 'POST');

    const client = new Client({ name: 'teste-mcp', version: '1.0.0' });
    const writeClient = new Client({ name: 'teste-mcp-escrita', version: '1.0.0' });
    try {
      const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: headers(mcpToken) } });
      await client.connect(transport);
      assert.equal(client.getServerVersion()?.name, 'sherlock');
      assert.equal(client.getServerVersion()?.title, 'Sherlock');
      const { tools } = await client.listTools();
      assert.equal(tools.length, 6);
      assert.ok(tools.every(({ annotations }) => annotations.readOnlyHint));
      assert.match(client.getInstructions(), /chame validar_commit_convencional com a mensagem final de cada commit/);
      const validateCommit = (mensagem) => client.callTool({
        name: 'validar_commit_convencional', arguments: { mensagem },
      });
      for (const mensagem of [
        'fix: corrige erro na busca',
        'DOCS(painel): explica o uso',
        'feat(api)!: altera o formato\r\n\r\nInclui o novo formato.\r\n\r\nBREAKING CHANGE: exige o novo campo\r\nRefs #123\r\n',
        'fix!: exige o novo formato\n\nBREAKING-CHANGE: consulte\no guia de migração',
      ]) {
        const validated = await validateCommit(mensagem);
        assert.equal(validated.isError ?? false, false);
        assert.deepEqual(JSON.parse(validated.content[0].text), {
          valida: true, mensagem: mensagem.replaceAll('\r\n', '\n'),
        });
      }
      for (const mensagem of [
        '', 'corrige a busca', 'fix: ', 'fix:  corrige a busca', 'fix( ): corrige a busca',
        'fix: corrige a busca\nCorpo sem separador.',
        'feat: altera o formato\n\nBreaking Change: exige o novo campo',
        'feat: altera o formato\n\nBREAKING CHANGE: \nRefs #123',
        'fix: corrige\u0000a busca',
      ]) {
        const invalidCommit = await validateCommit(mensagem);
        assert.equal(invalidCommit.isError, true, JSON.stringify(mensagem));
        assert.equal(JSON.parse(invalidCommit.content[0].text).valida, false);
      }
      const result = await client.callTool({ name: 'buscar_memoria', arguments: { query: 'logistica' } });
      assert.equal(JSON.parse(result.content[0].text)[0].id, note.id);
      const detail = await client.callTool({ name: 'ler_memoria', arguments: { id: note.id } });
      assert.equal(JSON.parse(detail.content[0].text).body, example.body);

      const runCvTool = async (args) => {
        const result = await client.callTool({ name: 'otimizar_curriculo', arguments: args });
        assert.equal(result.isError ?? false, false);
        return JSON.parse(result.content[0].text);
      };
      const missing = await runCvTool({});
      assert.equal(missing.status, 'descricao_necessaria');
      assert.match(missing.mensagem, /link da vaga ou a descrição completa/);
      const linkOnly = await runCvTool({ link_vaga: 'https://vagas.example/backend' });
      assert.equal(linkOnly.status, 'descricao_necessaria');
      assert.match(linkOnly.mensagem, /peça ao usuário para colá-la/);
      const description = 'Vaga Backend. Python obrigatório. Docker desejável.';
      const ready = await runCvTool({ descricao_vaga: description });
      assert.equal(ready.status, 'vaga_disponivel');
      assert.equal(ready.vaga.descricao, description);
      assert.match(ready.etapas.join('\n'), /Encerre o corpo do currículo .*Stack & Keywords:/);
      const pdf = await client.callTool({ name: 'gerar_curriculo_pdf', arguments: {
        titulo: 'Currículo', curriculo_markdown: '# Currículo\n\nDesenvolvimento de APIs.',
      } });
      const file = pdf.content.find(({ type }) => type === 'resource')?.resource;
      assert.equal(file?.mimeType, 'application/pdf');
      assert.equal(Buffer.from(file.blob, 'base64').subarray(0, 5).toString(), '%PDF-');
      assert.match(ready.etapas.join('\n'), /Match \/ Parcial \/ Gap/);
      assert.match(ready.etapas.join('\n'), /nota estimada de ATS de 0 a 100/);
      assert.match(ready.etapas.join('\n'), /sugira melhorias específicas/);

      const newNote = { title: '  Registro de arquitetura  ', category: 'outro', body: 'Integração com Nebulosa.' };
      const createCall = { name: 'criar_memoria', arguments: newNote };
      assert.equal((await client.callTool(createCall)).isError, true);

      await writeClient.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: headers(mcpWriteToken) },
      }));
      const availableTools = await writeClient.listTools();
      const catalog = await fetch(`${base}/api/mcp/tools`, { headers: headers(adminToken) });
      assert.equal(catalog.status, 200);
      assert.deepEqual(await catalog.json(), availableTools.tools.map(({ name, title, description, annotations }) => ({
        name, title, description, requiresWrite: annotations.readOnlyHint === false,
      })));
      const createTool = availableTools.tools.find(({ name }) => name === createCall.name);
      assert.equal(createTool?.annotations.readOnlyHint, false);
      const invalid = await writeClient.callTool({ ...createCall, arguments: { ...newNote, body: '  ' } });
      assert.equal(invalid.isError, true);
      const created = await writeClient.callTool(createCall);
      assert.equal(created.isError ?? false, false);
      const saved = JSON.parse(created.content[0].text);
      assert.ok(saved.id > 0);
      assert.equal(saved.title, newNote.title.trim());
      assert.equal(saved.source, '');
      const panelDetail = await fetch(`${base}/api/notes/${saved.id}`, { headers: headers(adminToken) });
      assert.deepEqual(await panelDetail.json(), saved);
      const indexed = await client.callTool({ name: 'buscar_memoria', arguments: { query: 'Nebulosa' } });
      assert.equal(JSON.parse(indexed.content[0].text)[0].id, saved.id);

      const updateCall = {
        name: 'atualizar_memoria',
        arguments: { id: note.id, version: note.version, body: 'Integração com TypeScript.' },
      };
      assert.equal((await client.callTool(updateCall)).isError, true);
      assert.equal(availableTools.tools.find(({ name }) => name === updateCall.name)?.annotations.readOnlyHint, false);
      const emptyUpdate = await writeClient.callTool({
        ...updateCall, arguments: { id: note.id, version: note.version },
      });
      assert.equal(emptyUpdate.isError, true);
      const updated = await writeClient.callTool(updateCall);
      assert.equal(updated.isError ?? false, false);
      const updatedNote = JSON.parse(updated.content[0].text);
      assert.deepEqual(updatedNote, {
        ...note, body: updateCall.arguments.body, version: note.version + 1, updatedAt: updatedNote.updatedAt,
      });
      const conflict = await writeClient.callTool({
        ...updateCall, arguments: { ...updateCall.arguments, body: 'Edição desatualizada.' },
      });
      assert.equal(conflict.isError, true);
      assert.match(JSON.parse(conflict.content[0].text).error, /A nota mudou/);
      const updatedDetail = await fetch(`${base}/api/notes/${note.id}`, { headers: headers(adminToken) });
      assert.deepEqual(await updatedDetail.json(), updatedNote);
      const updatedIndex = await client.callTool({ name: 'buscar_memoria', arguments: { query: 'TypeScript' } });
      assert.equal(JSON.parse(updatedIndex.content[0].text)[0].id, note.id);
    } finally {
      await Promise.all([client.close(), writeClient.close()]);
    }
    const exported = await fetch(`${base}/api/export`, { headers: headers(adminToken) });
    assert.equal((await exported.json()).notes.length, 2);
  } finally {
    if (http.listening) await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});

test('a chave mestra sozinha abre o painel e executa ferramentas de escrita do MCP', async () => {
  const masterToken = randomBytes(32).toString('base64url');
  const authorization = { Authorization: 'Bearer ' + masterToken };
  const store = openStore(':memory:');
  const http = createServer();
  const client = new Client({ name: 'teste-chave-mestra', version: '1.0.0' });
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    const base = `http://127.0.0.1:${port}`;
    http.on('request', createApp(store, { masterToken, port }));
    const login = await fetch(base + '/api/session', { method: 'POST', headers: authorization });
    assert.equal(login.status, 204);
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    const devices = await fetch(base + '/api/devices', { headers: { Cookie: cookie } });
    assert.match((await devices.json())[0].key, /^RAG_MASTER_TOKEN · ••••/);

    await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: authorization },
    }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.filter(({ annotations }) => annotations.readOnlyHint === false)
      .map(({ name }) => name), ['criar_documento', 'criar_memoria', 'atualizar_memoria']);
    const doc = await client.callTool({ name: 'criar_documento', arguments: {
      title: 'Reunião', body: '# Registro\n\nTermoexclusivodocumento',
    } });
    assert.equal(doc.isError ?? false, false);
    const savedDoc = JSON.parse(doc.content[0].text);
    const detail = await fetch(base + '/api/documents/' + savedDoc.id, { headers: { Cookie: cookie } });
    assert.equal((await detail.json()).body, '# Registro\n\nTermoexclusivodocumento');
    assert.deepEqual(store.search({ query: 'Termoexclusivodocumento' }), []);
    const documentUrl = base + '/api/documents/' + savedDoc.id;
    const editDocument = { title: 'Reunião revisada', body: '# Ata revisada' };
    const changes = { Cookie: cookie, 'X-Sherlock-Panel': '1', 'Content-Type': 'application/json' };
    const editResponse = await fetch(documentUrl, {
      method: 'PUT', headers: changes, body: JSON.stringify(editDocument),
    });
    assert.equal(editResponse.status, 200);
    assert.deepEqual(await editResponse.json(), { ...savedDoc, ...editDocument });
    assert.equal((await fetch(documentUrl, { method: 'DELETE' })).status, 401);
    assert.equal((await fetch(documentUrl, { method: 'DELETE', headers: changes })).status, 204);
    assert.equal((await fetch(documentUrl, { headers: changes })).status, 404);
    assert.equal((await fetch(documentUrl, {
      method: 'PUT', headers: changes, body: JSON.stringify(editDocument),
    })).status, 404);
    const created = await client.callTool({ name: 'criar_memoria', arguments: example });
    assert.equal(created.isError ?? false, false);
    const { id, version } = JSON.parse(created.content[0].text);
    const updated = await client.callTool({
      name: 'atualizar_memoria', arguments: { id, version, title: 'Atualizado pela chave mestra' },
    });
    assert.equal(updated.isError ?? false, false);
    const note = await fetch(base + '/api/notes/' + id, { headers: { Cookie: cookie } });
    assert.equal((await note.json()).title, 'Atualizado pela chave mestra');
  } finally {
    await client.close();
    if (http.listening) await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});

test('limita requisições por credencial e por IP na API e no MCP', async () => {
  const [adminToken, firstMcpToken, secondMcpToken] = Array.from({ length: 3 }, () => randomBytes(32).toString('base64url'));
  const store = openStore(':memory:');
  const http = createServer();
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, {
      adminToken, mcpTokens: [firstMcpToken, secondMcpToken], port,
      requestsPerIp: 8, requestsPerCredential: 2,
    }));
    const request = (route, token) => fetch(`http://127.0.0.1:${port}${route}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

    assert.equal((await request('/api/notes')).status, 401);
    for (let count = 0; count < 2; count++) {
      assert.equal((await request('/api/notes', adminToken)).status, 200);
    }
    const limitedAdmin = await request('/api/notes', adminToken);
    assert.equal(limitedAdmin.status, 429);
    assert.ok(Number(limitedAdmin.headers.get('Retry-After')) > 0);

    for (let count = 0; count < 2; count++) {
      assert.equal((await request('/mcp', firstMcpToken)).status, 405);
    }
    const limitedMcp = await request('/mcp', firstMcpToken);
    assert.equal(limitedMcp.status, 429);
    assert.ok(Number(limitedMcp.headers.get('Retry-After')) > 0);
    assert.equal((await request('/mcp', secondMcpToken)).status, 405);

    const limitedIp = await request('/mcp');
    assert.equal(limitedIp.status, 429);
    assert.ok(Number(limitedIp.headers.get('Retry-After')) > 0);
    assert.equal((await request('/healthz')).status, 200);
  } finally {
    if (http.listening) await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});
