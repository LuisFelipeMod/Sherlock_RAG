import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from './server.js';
import { openStore } from './store.js';

const adminToken = 'a'.repeat(43);
const mcpToken = 'b'.repeat(43);

test('o chat autenticado executa ferramentas do MCP e mostra as fontes para OpenAI e Claude', async () => {
  const store = openStore(':memory:');
  const note = store.save({ title: 'Projeto teste', body: 'Automação com Python.', category: 'projeto', source: 'Nota local' });
  const resumeMarkdown = '# Currículo\n\nAutomação em Python.\n\nStack & Keywords: Python, Automação';
  let providerError;
  const requests = [];
  const fetchModel = async (url, { body, headers }) => {
    if (providerError) return Response.json({ error: providerError }, { status: 429 });
    const request = JSON.parse(body);
    requests.push(request);
    const toolNames = request.tools.map(({ name }) => name);
    assert.deepEqual(toolNames, ['buscar_memoria', 'listar_memorias', 'ler_memoria', 'otimizar_curriculo', 'gerar_curriculo_pdf', 'criar_documento']);
    if (url === 'https://api.openai.com/v1/responses') {
      assert.equal(headers.Authorization, 'Bearer chave-openai-teste');
      assert.equal(request.store, false);
      if (request.input.at(-1).content?.startsWith('{"pedido":')) {
        assert.deepEqual(JSON.parse(request.input.at(-1).content), {
          pedido: 'Que prazo combinamos?',
          transcricao: 'A entrega ficou para sexta.',
        });
        assert.match(request.instructions, /Use a transcrição apenas como referência/);
        return Response.json({ status: 'completed', output: [
          { type: 'message', content: [{ type: 'output_text', text: 'Sexta.' }] },
        ] });
      }
      if (request.input.at(-1).content?.startsWith('Otimize meu CV para esta vaga: Python obrigatório.')) {
        assert.match(request.instructions, /acione otimizar_curriculo/);
        assert.match(request.instructions, /Encerre o corpo do currículo .*Stack & Keywords:/);
        return Response.json({ status: 'completed', output: [
          { type: 'function_call', call_id: 'call_cv', name: 'otimizar_curriculo',
            arguments: '{"descricao_vaga":"Python obrigatório."}' },
        ] });
      }
      if (request.input.at(-1).call_id === 'call_cv') {
        const workflow = JSON.parse(request.input.at(-1).output);
        assert.equal(workflow.status, 'vaga_disponivel');
        assert.ok(workflow.etapas.some((step) => step.includes('nota estimada de ATS')));
        if (request.input[0].content.includes('Automação')) {
          return Response.json({ status: 'completed', output: [{
            type: 'function_call', call_id: 'call_pdf', name: 'gerar_curriculo_pdf',
            arguments: JSON.stringify({ titulo: 'Currículo', curriculo_markdown: resumeMarkdown }),
          }] });
        }
        return Response.json({ status: 'completed', output: [
          { type: 'message', content: [{ type: 'output_text', text: 'Envie seu currículo base.' }] },
        ] });
      }
      if (request.input.at(-1).call_id === 'call_pdf') {
        assert.deepEqual(JSON.parse(request.input.at(-1).output), { arquivo: 'curriculo.pdf' });
        return Response.json({ status: 'completed', output: [
          { type: 'message', content: [{ type: 'output_text', text: resumeMarkdown }] },
        ] });
      }
      if (request.input.at(-1).role === 'user') {
        return Response.json({ status: 'completed', output: [
          { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque' },
          { type: 'function_call', call_id: 'call_1', name: 'buscar_memoria', arguments: '{"query":"Python"}' },
        ] });
      }
      assert.equal(request.input[1].encrypted_content, 'opaque');
      assert.equal(request.input.at(-1).call_id, 'call_1');
      assert.equal(JSON.parse(request.input.at(-1).output)[0].id, note.id);
      return Response.json({ status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: 'Seu projeto usa Python.' }] },
      ] });
    }

    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(headers['x-api-key'], 'chave-claude-teste');
    if (typeof request.messages.at(-1).content === 'string') {
      return Response.json({ stop_reason: 'tool_use', content: [
        { type: 'tool_use', id: 'toolu_1', name: 'ler_memoria', input: { id: note.id } },
      ] });
    }
    const [result] = request.messages.at(-1).content;
    assert.equal(result.tool_use_id, 'toolu_1');
    assert.equal(result.is_error, false);
    assert.equal(JSON.parse(result.content).body, note.body);
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Seu projeto usa Python.' }] });
  };

  const http = createServer();
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, {
      adminToken, mcpTokens: [mcpToken], port, fetchModel,
      chat: {
        openai: { key: 'chave-openai-teste', model: 'openai-teste' },
        anthropic: { key: 'chave-claude-teste', model: 'claude-teste' },
      },
    }));
    const base = `http://127.0.0.1:${port}/api/chat`;
    const page = await fetch(new URL('/chat', base));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /href="\/chat"/);
    const auth = (token) => ({ Authorization: `Bearer ${token}` });
    assert.equal((await fetch(`${base}/providers`)).status, 401);
    assert.equal((await fetch(`${base}/providers`, { headers: auth(mcpToken) })).status, 401);
    const providers = await fetch(`${base}/providers`, { headers: auth(adminToken) }).then((response) => response.json());
    assert.deepEqual(providers, [
      { id: 'openai', label: 'OpenAI', model: 'openai-teste' },
      { id: 'anthropic', label: 'Claude', model: 'claude-teste' },
    ]);
    const ask = (provider, messages, options) => fetch(base, {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, messages, ...options }),
    });
    assert.equal((await ask('openai', [{ role: 'assistant', content: 'Inválido' }])).status, 400);

    for (const { id } of providers) {
      const response = await ask(id, [{ role: 'user', content: 'Quais projetos usam Python?' }]);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        answer: 'Seu projeto usa Python.',
        sources: [{ id: note.id, title: note.title, source: note.source, updatedAt: note.updatedAt }],
      });
    }
    assert.equal(requests.length, 4);
    const voiceQuestion = [{ role: 'user', content: 'Que prazo combinamos?' }];
    const listeningContext = 'A entrega ficou para sexta.';
    assert.equal((await ask('openai', voiceQuestion, { listeningContext })).status, 400);
    const voiceResponse = await ask('openai', voiceQuestion, { voice: true, listeningContext });
    assert.equal(voiceResponse.status, 200);
    assert.deepEqual(await voiceResponse.json(), { answer: 'Sexta.', sources: [] });
    const cv = await ask('openai', [{ role: 'user', content: 'Otimize meu CV para esta vaga: Python obrigatório.' }]);
    assert.equal(cv.status, 200);
    assert.deepEqual(await cv.json(), { answer: 'Envie seu currículo base.', sources: [] });
    const finishedCv = await ask('openai', [{ role: 'user', content: 'Otimize meu CV para esta vaga: Python obrigatório. Experiência: Automação em Python.' }]);
    assert.equal(finishedCv.status, 200);
    const { answer, attachments } = await finishedCv.json();
    assert.equal(answer, resumeMarkdown);
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].name, 'curriculo.pdf');
    assert.equal(attachments[0].mimeType, 'application/pdf');
    assert.equal(Buffer.from(attachments[0].base64, 'base64').subarray(0, 5).toString(), '%PDF-');
    for (const [code, expected] of [
      ['insufficient_quota', /cota está esgotada/],
      ['rate_limit_exceeded', /temporariamente/],
      ['unknown', /HTTP 429/],
    ]) {
      providerError = { code };
      const response = await ask('openai', [{ role: 'user', content: 'Olá' }]);
      assert.equal(response.status, 429);
      assert.match((await response.json()).error, expected);
    }
  } finally {
    if (http.listening) await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});

test('o Gemini reaproveita o histórico e consulta a memória em rodadas sem estado', async () => {
  const store = openStore(':memory:');
  const note = store.save({ title: 'Projeto teste', body: 'Automação com Python.', category: 'projeto', source: 'Nota local' });
  const steps = [
    { type: 'thought', signature: 'assinatura-simulada' },
    { type: 'function_call', id: 'call_search', name: 'buscar_memoria', arguments: { query: 'Python' } },
    { type: 'function_call', id: 'call_invalid', name: 'ler_memoria', arguments: { id: 0 } },
  ];
  const messages = [
    { role: 'user', content: 'Olá' },
    { role: 'assistant', content: 'Em que posso ajudar?' },
    { role: 'user', content: 'Quais projetos usam Python?' },
  ];
  const input = messages.map(({ role, content }) => ({
    type: role === 'user' ? 'user_input' : 'model_output',
    content: [{ type: 'text', text: content }],
  }));
  let calls = 0;
  let catalogCalls = 0;
  const fetchModel = async (url, { method, headers, body, signal, redirect }) => {
    if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models?')) {
      assert.equal(headers['x-goog-api-key'], 'chave-gemini-teste');
      if (++catalogCalls === 1) return new Response(null, { status: 503 });
      const page = new URL(url).searchParams.get('pageToken');
      if (!page) return Response.json({
        models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }],
        nextPageToken: 'proxima',
      });
      assert.equal(page, 'proxima');
      return Response.json({ models: [
        { name: 'models/gemini-outro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-embedding', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] },
      ] });
    }
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(method, 'POST');
    assert.equal(redirect, 'error');
    assert.ok(signal instanceof AbortSignal);
    assert.equal(headers['x-goog-api-key'], 'chave-gemini-teste');
    assert.equal(headers['Api-Revision'], '2026-05-20');
    const request = JSON.parse(body);
    if (request.model === 'gemini-3.8-flash') {
      return Response.json({ status: 'completed', steps: [
        { type: 'model_output', content: [{ type: 'text', text: 'O modelo padrão respondeu.' }] },
      ] });
    }
    assert.equal(request.model, 'gemini-outro');
    assert.equal(request.store, false);
    assert.equal(request.previous_interaction_id, undefined);
    assert.equal(request.generation_config.thinking_level, 'high');
    assert.match(request.system_instruction, /consulte as ferramentas/);
    assert.deepEqual(request.tools.map(({ name }) => name), [
      'buscar_memoria', 'listar_memorias', 'ler_memoria', 'otimizar_curriculo', 'gerar_curriculo_pdf', 'criar_documento',
    ]);
    assert.equal(request.tools[0].parameters.properties.query.type, 'string');
    if (++calls === 1) {
      assert.deepEqual(request.input, input);
      return Response.json({ status: 'requires_action', steps });
    }
    assert.deepEqual(request.input.slice(0, 6), [...input, ...steps]);
    const [found, rejected] = request.input.slice(6);
    assert.equal(found.type, 'function_result');
    assert.equal(found.call_id, 'call_search');
    assert.equal(found.name, 'buscar_memoria');
    assert.equal(JSON.parse(found.result[0].text)[0].id, note.id);
    assert.equal(rejected.call_id, 'call_invalid');
    assert.equal(rejected.is_error, true);
    return Response.json({ status: 'completed', steps: [
      { type: 'thought', signature: 'outra-assinatura' },
      { type: 'model_output', content: [{ type: 'text', text: 'Seu projeto usa Python.' }] },
    ] });
  };

  const http = createServer();
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, {
      adminToken, mcpTokens: [mcpToken], port, fetchModel,
      chat: { gemini: { key: 'chave-gemini-teste', model: 'gemini-3.8-flash' } },
    }));
    const base = `http://127.0.0.1:${port}/api/chat`;
    const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const fallback = await fetch(base + '/providers', { headers });
    const defaultModel = { id: 'gemini', label: 'Gemini', model: 'gemini-3.8-flash' };
    assert.equal(fallback.headers.get('X-Sherlock-Gemini-Catalog'), 'unavailable');
    assert.deepEqual(await fallback.json(), [defaultModel]);
    const fallbackChat = await fetch(base, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini', messages }),
    });
    assert.equal(fallbackChat.status, 200);
    assert.deepEqual(await fallbackChat.json(), { answer: 'O modelo padrão respondeu.', sources: [] });
    const providers = await fetch(base + '/providers', { headers }).then((response) => response.json());
    assert.deepEqual(providers, [
      defaultModel,
      { id: 'gemini:gemini-outro', label: 'Gemini', model: 'gemini-outro' },
    ]);
    const audio = await fetch(base + '/audio', { headers }).then((response) => response.json());
    assert.deepEqual(audio, { enabled: false });
    const response = await fetch(base, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini:gemini-outro', effort: 'high', messages }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      answer: 'Seu projeto usa Python.',
      sources: [{ id: note.id, title: note.title, source: note.source, updatedAt: note.updatedAt }],
    });
    assert.equal(calls, 2);
    const unavailable = await fetch(base, {
      method: 'POST', headers, body: JSON.stringify({ provider: 'gemini:gemini-inexistente', messages }),
    });
    assert.equal(unavailable.status, 400);
    assert.equal(catalogCalls, 3);
  } finally {
    await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});

test('oculta o modelo Gemini limitado até o prazo, sem afetar os demais', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-08T07:58:00Z') });
  const store = openStore(':memory:');
  const http = createServer();
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    const adminToken = 'a'.repeat(43);
    const models = ['gemini-padrao', 'gemini-outro'];
    let limitedCalls = 0;
    const fetchModel = async (url, { body }) => {
      if (url.includes('/models?')) return Response.json({
        models: models.map((name) => ({ name: 'models/' + name, supportedGenerationMethods: ['generateContent'] })),
      });
      assert.match(url, /\/interactions$/);
      if (JSON.parse(body).model === 'gemini-outro') return Response.json({
        status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Outro modelo respondeu.' }] }],
      });
      const details = [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12s' }];
      if (++limitedCalls === 2) details.push({
        '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
        violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
      });
      return Response.json({ error: { status: 'RESOURCE_EXHAUSTED', details } }, { status: 429 });
    };
    http.on('request', createApp(store, {
      adminToken, mcpTokens: ['m'.repeat(43)], port, fetchModel,
      chat: { gemini: { key: 'chave-teste', model: models[0] } },
    }));
    const base = `http://127.0.0.1:${port}/api/chat`;
    const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const list = async () => {
      const response = await fetch(base + '/providers', { headers });
      return {
        models: (await response.json()).map(({ model }) => model),
        limited: response.headers.get('X-Sherlock-Gemini-Quota'),
      };
    };
    const ask = (provider) => fetch(base, {
      method: 'POST', headers, body: JSON.stringify({ provider, messages: [{ role: 'user', content: 'Olá' }] }),
    });
    assert.deepEqual(await list(), { models, limited: null });
    const first = await ask('gemini');
    assert.equal(first.status, 429);
    assert.equal(first.headers.get('Retry-After'), '12');
    assert.equal(first.headers.get('X-Sherlock-Gemini-Quota'), 'limited');
    assert.deepEqual(await list(), { models: [models[1]], limited: 'limited' });
    assert.equal((await ask('gemini')).status, 429);
    assert.equal(limitedCalls, 1);
    assert.equal((await ask('gemini:gemini-outro')).status, 200);
    t.mock.timers.tick(12_000);
    assert.deepEqual(await list(), { models, limited: null });
    const daily = await ask('gemini');
    assert.equal(daily.status, 429);
    assert.equal(daily.headers.get('Retry-After'), '108');
    t.mock.timers.tick(107_000);
    assert.deepEqual(await list(), { models: [models[1]], limited: 'limited' });
    t.mock.timers.tick(1000);
    assert.deepEqual(await list(), { models, limited: null });
  } finally {
    await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});

test('o chat transcreve áudio autenticado sem usar o provedor de conversa', async () => {
  const store = openStore(':memory:');
  const http = createServer();
  let calls = 0;
  const audio = new Uint8Array([1, 2, 3]);
  let transcription = '  Quais projetos usam Python?  ';
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, {
      adminToken, mcpTokens: [mcpToken], port,
      chat: { openai: { key: 'chave-openai-teste', model: 'modelo-do-chat' } },
      fetchModel: async (url, { body, headers }) => {
        calls++;
        assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
        assert.equal(headers.Authorization, 'Bearer chave-openai-teste');
        assert.equal(body.get('model'), 'gpt-transcribe');
        const file = body.get('file');
        assert.equal(file.name, 'audio.webm');
        assert.equal(file.type, 'audio/webm');
        assert.deepEqual(new Uint8Array(await file.arrayBuffer()), audio);
        return Response.json({ text: transcription });
      },
    }));
    const url = `http://127.0.0.1:${port}/api/chat/audio`;
    const Authorization = `Bearer ${adminToken}`;
    const send = (headers) => fetch(url, { method: 'POST', headers, body: audio });
    assert.equal((await send({ 'Content-Type': 'audio/webm' })).status, 401);
    const availability = await fetch(url, { headers: { Authorization } });
    assert.deepEqual(await availability.json(), { enabled: true });
    assert.equal((await send({ Authorization, 'Content-Type': 'text/plain' })).status, 400);
    assert.equal(calls, 0);
    const response = await send({ Authorization, 'Content-Type': 'audio/webm; codecs=opus' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { transcript: 'Quais projetos usam Python?' });
    transcription = ' ';
    assert.equal((await send({ Authorization, 'Content-Type': 'audio/webm' })).status, 422);
    assert.equal(calls, 2);
  } finally {
    if (http.listening) await new Promise((resolve) => http.close(resolve));
    store.close();
  }
});

test('o chat cria documento solicitado sem expô-lo nas fontes da memória', async () => {
  const store = openStore(':memory:');
  const http = createServer();
  let turns = 0;
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, {
      adminToken, mcpTokens: [mcpToken], port,
      chat: { openai: { key: 'teste', model: 'teste' } },
      fetchModel: async (_url, { body }) => {
        const input = JSON.parse(body).input;
        if (++turns === 1) return Response.json({ status: 'completed', output: [{
          type: 'function_call', call_id: 'documento', name: 'criar_documento',
          arguments: JSON.stringify({ title: 'Resumo', body: '# Conversa\n\nInformação reservada.' }),
        }] });
        assert.equal(JSON.parse(input.at(-1).output).title, 'Resumo');
        return Response.json({ status: 'completed', output: [{
          type: 'message', content: [{ type: 'output_text', text: 'Documento criado.' }],
        }] });
      },
    }));
    const base = `http://127.0.0.1:${port}/api`;
    const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
    const response = await fetch(base + '/chat', {
      method: 'POST', headers, body: JSON.stringify({
        provider: 'openai', messages: [{ role: 'user', content: 'Crie um documento com o resumo.' }],
      }),
    });
    assert.deepEqual(await response.json(), { answer: 'Documento criado.', sources: [] });
    const list = await (await fetch(base + '/documents', { headers })).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].body, undefined);
    const saved = await (await fetch(base + '/documents/' + list[0].id, { headers })).json();
    assert.equal(saved.body, '# Conversa\n\nInformação reservada.');
    assert.deepEqual(store.search({ query: 'reservada' }), []);
    assert.equal((await fetch(base + '/documents/' + list[0].id)).status, 401);
  } finally {
    if (http.listening) await new Promise(resolve => http.close(resolve));
    store.close();
  }
});

test('o chat libera todas as ferramentas para o login com a chave mestra', async () => {
  const masterToken = 'm'.repeat(43);
  const store = openStore(':memory:');
  const http = createServer();
  const baseTools = ['buscar_memoria', 'listar_memorias', 'ler_memoria', 'otimizar_curriculo', 'gerar_curriculo_pdf', 'criar_documento'];
  const note = { title: 'Projeto teste', category: 'projeto', body: 'Descrição inicial.' };
  const toolCall = (name, args) => Response.json({ status: 'completed', output: [{
    type: 'function_call', call_id: name, name, arguments: JSON.stringify(args),
  }] });
  http.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const port = http.address().port;
    http.on('request', createApp(store, {
      adminToken, masterToken, mcpTokens: [mcpToken], port,
      chat: { openai: { key: 'teste', model: 'teste' } },
      fetchModel: async (_url, { body }) => {
        const { input, tools } = JSON.parse(body);
        const master = input[0].content === 'Crie e atualize uma nota.';
        const names = tools.map(({ name }) => name);
        assert.deepEqual(names, master ? [...baseTools, 'criar_memoria', 'atualizar_memoria'] : baseTools);
        const item = input.at(-1);
        if (item.role === 'user') return toolCall('criar_memoria', note);
        if (master && item.call_id === 'criar_memoria') {
          const saved = JSON.parse(item.output);
          return toolCall('atualizar_memoria', { id: saved.id, version: saved.version, body: 'Descrição atualizada.' });
        }
        if (master) assert.equal(JSON.parse(item.output).body, 'Descrição atualizada.');
        else assert.equal(item.output, 'Ferramenta ou argumentos inválidos.');
        return Response.json({ status: 'completed', output: [{
          type: 'message', content: [{ type: 'output_text', text: 'Pedido processado.' }],
        }] });
      },
    }));
    const base = `http://127.0.0.1:${port}/api`;
    async function chatAs(token, content) {
      const login = await fetch(base + '/session', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token },
      });
      assert.equal(login.status, 204);
      const response = await fetch(base + '/chat', {
        method: 'POST',
        headers: {
          Cookie: login.headers.getSetCookie()[0].split(';')[0],
          'Content-Type': 'application/json',
          'X-Sherlock-Panel': '1',
        },
        body: JSON.stringify({ provider: 'openai', messages: [{ role: 'user', content }], canWriteNotes: true }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { answer: 'Pedido processado.', sources: [] });
    }
    await chatAs(adminToken, 'Crie uma nota.');
    assert.equal(store.list().length, 0);
    await chatAs(masterToken, 'Crie e atualize uma nota.');
    const [saved] = store.export();
    assert.equal(saved.body, 'Descrição atualizada.');
    assert.equal(saved.version, 2);
  } finally {
    if (http.listening) await new Promise(resolve => http.close(resolve));
    store.close();
  }
});
