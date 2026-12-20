import { createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from 'jose';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const direct = 'chatgpt.tokens.use.direct';
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));
const random = () => randomBytes(32).toString('base64url');
const stale = () => new PlanError('A conexão mudou. Conecte sua conta novamente.');

export class PlanError extends Error {}

export function forwardPlanLimits(headers, res) {
  for (const name of ['primary', 'secondary']) {
    const minutes = Number(headers.get(`x-codex-${name}-window-minutes`));
    const window = minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : null;
    const used = headers.get(`x-codex-${name}-used-percent`);
    const percent = Number(used);
    if (window && used?.trim() && Number.isFinite(percent) && percent >= 0 && percent <= 100) {
      res.set(`X-Sherlock-Plan-Remaining-${window}`, String(100 - percent));
    }
  }
}

export function openPlanStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_host (id INTEGER PRIMARY KEY CHECK (id=1), host TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plan_accounts (
      device TEXT PRIMARY KEY REFERENCES device_sessions(id) ON DELETE CASCADE, record TEXT NOT NULL
    )`);
  db.prepare('INSERT OR IGNORE INTO plan_host VALUES (1, ?)').run('urn:uuid:' + randomUUID());
  const read = db.prepare('SELECT record FROM plan_accounts WHERE device = ?');
  const update = db.prepare('UPDATE plan_accounts SET record = ? WHERE device = ? AND record = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO plan_accounts VALUES (?, ?)');
  return {
    host: db.prepare('SELECT host FROM plan_host').get().host,
    read: (device) => read.get(device)?.record,
    save(device, previous, record) {
      const result = previous ? update.run(record, device, previous) : insert.run(device, record);
      if (!result.changes) throw stale();
    },
  };
}

async function verifyIdentity(token, client, nonce) {
  const { payload } = await jwtVerify(token, jwks, {
    issuer, audience: client, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'nonce'],
  });
  if (payload.nonce !== nonce || typeof payload.sub !== 'string' || !payload.sub ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== client)) throw stale();
  return payload;
}

export function registerPlan(app, api, { store, keys, publicOrigin, port, clientId, clientSecret,
  fetchPlan = fetch, verify = verifyIdentity }) {
  const enabled = !publicOrigin || Boolean(clientId);
  const redirect = (publicOrigin || `http://127.0.0.1:${port}`) + '/auth/chatgpt/callback';
  const attempts = new Map();
  const refreshes = new Map();

  function context(res) {
    const device = res.locals.device;
    if (!enabled || !device) throw new PlanError('Entre no painel em um navegador com o uso do plano habilitado.');
    const key = new Uint8Array(hkdfSync('sha256', keys[res.locals.credentialIndex], device, 'sherlock/chatgpt/v1', 32));
    return { device, key };
  }

  async function read(ctx) {
    const previous = store.read(ctx.device);
    const account = previous ? (await jwtDecrypt(previous, ctx.key, {
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    })).payload : {};
    if (previous && account.installation !== (publicOrigin ? publicOrigin + '/' + clientId : store.host)) {
      return { account: {}, previous };
    }
    return { account, previous };
  }

  async function save(ctx, previous, data) {
    const encrypted = await new EncryptJWT({ ...data, installation: publicOrigin ? publicOrigin + '/' + clientId : store.host }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(ctx.key);
    store.save(ctx.device, previous, encrypted);
  }

  async function exchange(params) {
    if (publicOrigin && clientSecret) params.client_secret = clientSecret;
    const response = await fetchPlan(issuer + '/api/accounts/oauth/token', {
      method: 'POST', body: new URLSearchParams({ ...params, resource }), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new PlanError('O ChatGPT recusou a autorização. Reconecte sua conta.');
    const data = await response.json();
    if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw stale();
    return data;
  }

  async function loadToken(ctx) {
    const { account, previous } = await read(ctx);
    if (!account.access) throw new PlanError('Conecte sua conta ChatGPT para usar o plano.');
    if (account.until > Date.now() + 60_000) return account.access;
    if (!account.refresh) throw stale();
    const data = await exchange({ grant_type: 'refresh_token', client_id: account.client, refresh_token: account.refresh });
    if (data.scope && !data.scope.split(' ').includes(direct)) throw stale();
    await save(ctx, previous, { ...account, access: data.access_token, refresh: data.refresh_token || account.refresh,
      until: Date.now() + 1000 * data.expires_in });
    return data.access_token;
  }

  function access(ctx) {
    if (!refreshes.has(ctx.device)) {
      const job = loadToken(ctx).finally(() => refreshes.delete(ctx.device));
      refreshes.set(ctx.device, job);
    }
    return refreshes.get(ctx.device);
  }

  function route(handle) {
    return async (req, res) => {
      try { await handle(req, res, context(res)); }
      catch (error) {
        res.status(400).json({ error: error instanceof PlanError ? error.message : 'Falha ao conectar ao ChatGPT. Tente novamente.' });
      }
    };
  }

  api.get('/chat/plan', async (_req, res) => {
    if (!enabled || !res.locals.device) return res.json({ enabled: false });
    const { account } = await read(context(res));
    return res.json({ enabled, connected: Boolean(account.access), account: account.email || '', registered: Boolean(account.client) });
  });
  api.post('/chat/plan/start', route(async (req, res, ctx) => {
    const { account, previous } = await read(ctx);
    for (const [id, entry] of attempts) {
      if (entry.until <= Date.now() || entry.device === ctx.device) attempts.delete(id);
    }
    if (account.access && req.body?.newAccount) throw new PlanError('Desconecte a conta atual antes de conectar outra.');
    const state = random();
    const client = (publicOrigin && clientId) || (req.body?.newAccount ? undefined : account.client);
    const nonce = random();
    const verifier = random();
    const origin = publicOrigin || 'http://' + req.get('host');
    attempts.set(state, { origin, device: ctx.device, client, nonce, verifier, previous,
      subject: req.body?.newAccount ? undefined : account.subject, until: Date.now() + 600000 });
    const url = new URL(issuer + '/api/accounts/authorize');
    url.search = new URLSearchParams({
      client_id: client || 'dynamic_agent_client',
      ...(!client ? { agent_name_hint: 'Sherlock' } : {}),
      ...(account.client && !account.access && !req.body?.newAccount ? { prompt: 'consent' } : {}),
      ...(!publicOrigin ? { ext_agent_host_id: store.host } : {}),
      response_type: 'code', redirect_uri: redirect, resource, scope: 'openid profile email offline_access resource.invoke ' + direct,
      state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    res.json({ url: url.href });
  }));

  app.get('/auth/chatgpt/callback', (req, res) => {
    const attempt = attempts.get(req.query.state);
    if (!attempt || attempt.ticket || attempt.until <= Date.now()) return res.status(400).send('Autorização expirada. Volte ao chat e tente novamente.');
    const { code, client_id: issued, error } = req.query;
    attempt.ticket = random();
    attempt.code = typeof code === 'string' && code.length <= 8192 ? code : '';
    attempt.denied = Boolean(error);
    attempt.invalid = (!attempt.client && !issued) || (attempt.client && issued && issued !== attempt.client);
    attempt.client ||= issued;
    const hash = new URLSearchParams({ planState: req.query.state, ticket: attempt.ticket });
    res.redirect(303, attempt.origin + '/chat#' + hash);
  });

  api.post('/chat/plan/finish', route(async (req, res, ctx) => {
    const attempt = attempts.get(req.body?.state);
    if (!attempt || !attempt.ticket || attempt.ticket !== req.body.ticket ||
        attempt.device !== ctx.device || attempt.until <= Date.now()) throw stale();
    attempts.delete(req.body.state);
    if (attempt.denied) throw new PlanError('A autorização do ChatGPT foi cancelada.');
    if (!attempt.code || attempt.invalid || typeof attempt.client !== 'string' || attempt.client === 'dynamic_agent_client') throw stale();
    const data = await exchange({ grant_type: 'authorization_code', client_id: attempt.client, code: attempt.code,
      code_verifier: attempt.verifier, redirect_uri: redirect });
    const identity = await verify(data.id_token, attempt.client, attempt.nonce);
    if (attempt.subject && attempt.subject !== identity.sub) throw stale();
    if (!data.scope?.split(' ').includes(direct)) {
      await save(ctx, attempt.previous, { client: attempt.client, subject: identity.sub, email: identity.email || '' });
      throw new PlanError('Autorize o uso do seu plano para fazer perguntas pelo Sherlock.');
    }
    await save(ctx, attempt.previous, { client: attempt.client, subject: identity.sub, email: identity.email || identity.name || '',
      refresh: data.refresh_token || '', access: data.access_token, until: Date.now() + 1000 * data.expires_in });
    res.sendStatus(204);
  }));

  api.delete('/chat/plan', route(async (_req, res, ctx) => {
    if (refreshes.has(ctx.device)) await refreshes.get(ctx.device).catch(() => {});
    const { account, previous } = await read(ctx);
    if (!previous) return res.sendStatus(204);
    await save(ctx, previous, { client: account.client, subject: account.subject, email: account.email });
    if (account.refresh) {
      const params = { token: account.refresh, token_type_hint: 'refresh_token', client_id: account.client };
      if (publicOrigin && clientSecret) params.client_secret = clientSecret;
      const result = await fetchPlan(issuer + '/api/accounts/oauth/revoke', {
        method: 'POST', body: new URLSearchParams(params), redirect: 'error', signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (!result?.ok) throw new PlanError('Conta removida deste dispositivo. Confira a revogação em Configurações no ChatGPT.');
    }
    res.sendStatus(204);
  }));

  api.get('/chat/plan/models', route(async (_req, res, ctx) => {
    const token = await access(ctx);
    const response = await fetchPlan(resource + '/models', {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new PlanError('Falha ao consultar os modelos do plano. Confira a autorização da conta.');
    const { models } = await response.json();
    forwardPlanLimits(response.headers, res);
    res.json(models.filter((m) => m.visibility === 'list' && typeof m.slug === 'string')
      .map((m) => ({ id: 'chatgpt:' + m.slug, label: 'Plano ChatGPT', model: m.display_name || m.slug })));
  }));
  return { token: (res) => access(context(res)) };
}
