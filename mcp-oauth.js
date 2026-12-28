import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createLocalJWKSet, errors, jwtVerify } from 'jose';

export const mcpOAuthPath = '/mcp-oauth';
export const mcpReadScope = 'memoria:read';
export const mcpWriteScope = 'memoria:write';

export function createMcpOAuth({ provider, publicJwks, resourceScopes }) {
  const resource = new URL(mcpOAuthPath, provider.issuer);
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  const metadataPath = new URL(metadataUrl).pathname;
  const metadata = {
    resource: resource.href,
    resource_name: 'Sherlock',
    authorization_servers: [provider.issuer],
    scopes_supported: resourceScopes,
    bearer_methods_supported: ['header'],
  };
  const jwks = createLocalJWKSet(publicJwks);
  const verification = {
    issuer: provider.issuer,
    audience: resource.href,
    algorithms: ['RS256'],
    typ: 'at+jwt',
    requiredClaims: ['exp', 'sub', 'client_id', 'grant_id'],
  };
  const challenge = `Bearer resource_metadata="${metadataUrl}", scope="${resourceScopes.join(' ')}"`;

  async function requireReadAccess(req, res, next) {
    const authorization = req.get('authorization');
    if (!authorization) return res.set('WWW-Authenticate', challenge).status(401).end();

    const token = /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(authorization)?.[1];
    const invalidToken = () => res.set('WWW-Authenticate', `${challenge}, error="invalid_token"`)
      .status(401).json({ error: 'invalid_token' });
    if (!token) return invalidToken();

    let claims;
    try {
      ({ payload: claims } = await jwtVerify(token, jwks, verification));
    } catch (error) {
      if (error instanceof errors.JOSEError) return invalidToken();
      return next(error);
    }

    const grant = await provider.Grant.find(claims.grant_id);
    if (!grant || grant.accountId !== claims.sub || grant.clientId !== claims.client_id) return invalidToken();
    const scopes = typeof claims.scope === 'string' ? claims.scope.split(' ') : [];
    const granted = grant.getResourceScope(resource.href).split(' ');
    if (!scopes.includes(mcpReadScope) || !granted.includes(mcpReadScope)) {
      return res.set('WWW-Authenticate', `${challenge}, error="insufficient_scope"`)
        .status(403).json({ error: 'insufficient_scope' });
    }
    res.locals.oauthSubject = claims.sub;
    res.locals.oauthCanWrite = resourceScopes.includes(mcpWriteScope) && scopes.includes(mcpWriteScope) && granted.includes(mcpWriteScope);
    next();
  }

  return { metadata, metadataPath, requireReadAccess };
}
