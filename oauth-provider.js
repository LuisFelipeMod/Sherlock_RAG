import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import express from 'express';
import Provider, { errors, interactionPolicy } from 'oidc-provider';
import { mcpOAuthPath, mcpReadScope, mcpWriteScope } from './mcp-oauth.js';

const owner = 'sherlock-owner';
const interactionPath = '/oauth/interaction';
const fiveMinutes = 300;
const thirtyDays = 30 * 24 * 60 * 60;
const grants = ['authorization_code', 'refresh_token'];
const clientAuthMethods = ['none', 'client_secret_basic', 'client_secret_post'];
const loopbacks = ['http://127.0.0.1/oauth/callback', 'http://localhost/oauth/callback'];
const discoveryPaths = ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'];

function platformFor(callback) {
  if (typeof callback !== 'string' || callback.length > 512) return;
  const url = URL.parse(callback);
  if (url?.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return;
  if (url.hostname === 'chatgpt.com' && (url.pathname === '/connector_platform_oauth_redirect' ||
      /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(url.pathname))) return 'ChatGPT';
  if (url.hostname === 'oauth-redirect.googleusercontent.com' && /^\/[ra]\/[A-Za-z0-9_./~-]+$/.test(url.pathname)) return 'Gemini';
}

function registerClient(ctx) {
  const { redirect_uris: redirects, token_endpoint_auth_method: method = 'client_secret_basic' } = ctx.oidc.body;
  const platform = Array.isArray(redirects) && platformFor(redirects[0]);
  if (!platform || redirects.length > 5 || !redirects.every((uri) => platformFor(uri) === platform)) {
    throw new errors.InvalidRedirectUri('Use the HTTPS callback URLs for ChatGPT or Gemini');
  }
  if (!clientAuthMethods.includes(method)) throw new errors.InvalidClientMetadata('Unsupported client authentication method');

  // oidc-provider reads this metadata after allocating the client ID.
  ctx.oidc.body = {
    client_name: platform, redirect_uris: redirects, token_endpoint_auth_method: method,
    grant_types: grants, response_types: ['code'],
  };
  return randomUUID();
}

function parseSigningKeys(value) {
  try {
    const { keys } = JSON.parse(value);
    if (!Array.isArray(keys) || !keys.length || new Set(keys.map(({ kid }) => kid)).size !== keys.length) throw new Error();
    const publicKeys = keys.map((key) => {
      if (key.kty !== 'RSA' || key.alg !== 'RS256' || key.use !== 'sig' || !key.kid || !key.d) throw new Error();
      const privateKey = createPrivateKey({ key, format: 'jwk' });
      if (privateKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error();
      return { ...createPublicKey(privateKey).export({ format: 'jwk' }), kid: key.kid, alg: key.alg, use: key.use };
    });
    return { jwks: { keys }, publicJwks: { keys: publicKeys } };
  } catch {
    throw new Error('RAG_MCP_OAUTH_JWKS deve conter chaves privadas RSA de pelo menos 2048 bits, com kid único, alg RS256 e use sig.');
  }
}

export function createOAuthProvider(store, publicOrigin, { signingKeys, cookieKey, supportsWrite } = {}) {
  if (!signingKeys && !cookieKey) return;
  if (!publicOrigin || !signingKeys || !/^[A-Za-z0-9_-]{43,}$/.test(cookieKey ?? '')) {
    throw new Error('Configure RAG_PUBLIC_ORIGIN, RAG_MCP_OAUTH_JWKS e RAG_MCP_OAUTH_COOKIE_KEY para habilitar o provedor OAuth.');
  }
  const { jwks, publicJwks } = parseSigningKeys(signingKeys);
  const resource = new URL(mcpOAuthPath, publicOrigin).href;
  const resourceScopes = supportsWrite ? [mcpReadScope, mcpWriteScope] : [mcpReadScope];
  const policy = interactionPolicy.base();
  const { Check } = interactionPolicy;
  policy.get('consent').checks.add(new Check('sherlock_approval', 'Approve access in Sherlock', ({ oidc }) =>
    oidc.result?.consent?.grantId ? Check.NO_NEED_TO_PROMPT : Check.REQUEST_PROMPT));

  const provider = new Provider(publicOrigin, {
    adapter: store.oauthAdapter(),
    jwks,
    cookies: {
      keys: [cookieKey],
      names: { session: 'sherlock-oidc-session', interaction: 'sherlock-oidc-interaction', resume: 'sherlock-oidc-resume' },
      short: { secure: true, httpOnly: true, sameSite: 'lax', signed: true },
      long: { secure: true, httpOnly: true, sameSite: 'lax', signed: true },
    },
    clients: [{
      client_id: 'sherlock-gemini-cli', client_name: 'Gemini CLI', application_type: 'native',
      token_endpoint_auth_method: 'none', redirect_uris: loopbacks, grant_types: grants, response_types: ['code'],
    }],
    clientAuthMethods,
    responseTypes: ['code'],
    pkce: { required: () => true },
    ttl: {
      AccessToken: fiveMinutes, IdToken: fiveMinutes, Interaction: fiveMinutes, Session: 3600,
      AuthorizationCode: 90, RefreshToken: thirtyDays, Grant: thirtyDays,
    },
    interactions: { policy, url: (_ctx, { uid }) => `${interactionPath}/${uid}` },
    routes: {
      authorization: '/oauth/authorize', token: '/oauth/token', jwks: '/oauth/jwks',
      registration: '/oauth/register', revocation: '/oauth/revoke',
    },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      registration: { enabled: true, idFactory: registerClient, issueRegistrationAccessToken: false },
      revocation: { enabled: true, allowedPolicy: (_ctx, client, token) => client.clientId === token.clientId },
      resourceIndicators: {
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo(_ctx, indicator) {
          if (indicator !== resource) throw new errors.InvalidTarget();
          return {
            audience: resource, scope: resourceScopes.join(' '), accessTokenFormat: 'jwt', accessTokenTTL: fiveMinutes,
            jwt: { sign: { alg: 'RS256', kid: jwks.keys[0].kid } },
          };
        },
      },
    },
    findAccount: async (_ctx, accountId) => accountId === owner ? { accountId, claims: async () => ({ sub: owner }) } : undefined,
    extraTokenClaims: (_ctx, token) => ({ grant_id: token.grantId }),
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    expiresWithSession: () => false,
    rotateRefreshToken: true,
    renderError: (ctx) => {
      ctx.type = 'html';
      ctx.body = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Autorização · Sherlock</title><h1>Autorização indisponível</h1><p>Volte ao cliente e inicie a conexão novamente.</p></html>';
    },
  });
  provider.use(async (ctx, next) => {
    await next();
    if (discoveryPaths.includes(ctx.path) && ctx.status === 200) {
      ctx.body.scopes_supported = [...ctx.body.scopes_supported, ...resourceScopes];
    }
  });
  provider.proxy = true;
  return { provider, publicJwks, resourceScopes };
}

function canApproveWrite(access, requested) {
  return access === mcpWriteScope && requested.includes(mcpReadScope) && requested.includes(mcpWriteScope);
}

function approvalPage(clientName, uid, access, showFullAccess) {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Autorizar acesso · Sherlock</title><link rel="stylesheet" href="/style.css"></head>
<body><main><section class="card" aria-labelledby="approval-title">
<h1 id="approval-title">Autorizar ${clientName}</h1>
<p>Permita que este cliente busque, liste e leia as notas do Sherlock. O acesso pode ser renovado enquanto a autorização estiver válida.</p>
${access ? '' : '<p><a href="/" target="_blank" rel="noopener">Abra o painel do Sherlock</a>, entre com a chave principal ou mestra, volte e recarregue esta página para autorizar.</p>'}
${showFullAccess ? '<p>O acesso completo também permite criar e atualizar notas, criar documentos e usar as ferramentas de currículo e de validação de commits.</p>' : ''}
<form class="form-actions" method="post" action="${interactionPath}/${uid}">
${access ? '<button type="submit" name="decision" value="approve">Autorizar leitura</button>' : ''}
${showFullAccess ? '<button type="submit" name="decision" value="approve-write">Autorizar acesso completo</button>' : ''}
<button type="submit" name="decision" value="deny" class="secondary">Recusar</button>
</form></section></main></body></html>`;
}

export function registerOAuthProvider(app, provider, { panelAccess, rateLimiter }) {
  const callback = provider.callback();
  const interactionRoute = `${interactionPath}/:uid`;
  function publicHttps(req, _res, next) {
    // The public HTTPS origin and Host have already been checked by Sherlock.
    req.headers['x-forwarded-proto'] = 'https';
    delete req.headers['x-forwarded-host'];
    next();
  }
  app.use('/oauth', rateLimiter, publicHttps);
  app.use(['/oauth/authorize', interactionPath], (_req, res, next) => {
    // OAuth popups must be able to return to their client's window.
    res.removeHeader('Cross-Origin-Opener-Policy');
    res.removeHeader('Cross-Origin-Embedder-Policy');
    next();
  });

  async function loadInteraction(req, res, next) {
    try {
      const interaction = await provider.interactionDetails(req, res);
      if (interaction.uid !== req.params.uid || !/^[A-Za-z0-9_-]+$/.test(interaction.uid) || interaction.result) {
        return res.status(400).send('Autorização inválida. Inicie a conexão novamente.');
      }
      res.locals.interaction = interaction;
      next();
    } catch (error) {
      if (error instanceof errors.SessionNotFound) return res.status(400).send('Autorização expirada. Inicie a conexão novamente.');
      next(error);
    }
  }

  app.get(interactionRoute, loadInteraction, async (req, res) => {
    const { uid, params } = res.locals.interaction;
    const client = await provider.Client.find(params.client_id);
    const name = client?.redirectUris.some((uri) => loopbacks.includes(uri)) ? 'Gemini CLI' : platformFor(params.redirect_uri);
    if (!name) return res.sendStatus(400);
    const access = panelAccess(req, res);
    const requested = (params.scope ?? '').split(' ');
    res.set('Referrer-Policy', 'same-origin').type('html').send(approvalPage(name, uid, access, canApproveWrite(access, requested)));
  });

  app.post(interactionRoute, express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 2 }), loadInteraction, async (req, res) => {
    if (req.get('origin') !== provider.issuer) return res.sendStatus(403);
    if (req.body?.decision === 'deny') return provider.interactionFinished(req, res, { error: 'access_denied' });
    const write = req.body?.decision === 'approve-write';
    if (!write && req.body?.decision !== 'approve') return res.sendStatus(400);
    const access = panelAccess(req, res);
    if (!access) return res.status(403).send('Entre no painel com a chave principal ou mestra e volte à página de autorização.');

    const { params } = res.locals.interaction;
    const requested = (params.scope ?? '').split(' ');
    if (write && !canApproveWrite(access, requested)) return res.sendStatus(403);

    // Each consent gets a fresh grant, so a read-only approval cannot inherit a previous write grant.
    const grant = new provider.Grant({ accountId: owner, clientId: params.client_id });
    const resource = new URL(mcpOAuthPath, provider.issuer).href;
    grant.addOIDCScope(requested.filter((scope) => scope === 'openid' || scope === 'offline_access').join(' '));
    if (requested.includes(mcpReadScope)) grant.addResourceScope(resource, mcpReadScope);
    if (write) grant.addResourceScope(resource, mcpWriteScope);
    else if (requested.includes(mcpWriteScope)) grant.rejectResourceScope(resource, mcpWriteScope);
    await provider.interactionFinished(req, res, {
      login: { accountId: owner }, consent: { grantId: await grant.save() },
    });
  });

  app.all('/oauth/{*route}', callback);
  app.get(discoveryPaths, publicHttps, callback);
}
