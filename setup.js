import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const token = () => randomBytes(32).toString('base64url');
const oauth = process.argv[2] === '--oauth';
const filename = oauth ? '.env.oauth' : '.env';

function oauthVariables() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...privateKey.export({ format: 'jwk' }), kid: randomUUID(), alg: 'RS256', use: 'sig' };
  return [
    `RAG_MCP_OAUTH_JWKS='${JSON.stringify({ keys: [key] })}'`,
    `RAG_MCP_OAUTH_COOKIE_KEY=${token()}`,
  ];
}

try {
  const variables = oauth ? oauthVariables() : [
    `RAG_MASTER_TOKEN=${token()}`,
    `RAG_ADMIN_TOKEN=${token()}`,
    `RAG_MCP_TOKENS=${[token(), token(), token()].join(',')}`,
  ];
  writeFileSync(new URL(filename, import.meta.url), variables.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  console.log(oauth ? 'Chaves OAuth geradas em .env.oauth.' : 'Configuração criada em .env. Execute npm start para abrir o painel.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log(`O arquivo ${filename} já existe.`);
}
