import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const token = () => randomBytes(32).toString('base64url');
const content = [
  `RAG_MASTER_TOKEN=${token()}`,
  `RAG_ADMIN_TOKEN=${token()}`,
  `RAG_MCP_TOKENS=${[token(), token(), token()].join(',')}`,
  '',
].join('\n');

try {
  writeFileSync(new URL('.env', import.meta.url), content, { flag: 'wx', mode: 0o600 });
  console.log('Configuração criada em .env. Execute npm start para abrir o painel.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('O arquivo .env já existe.');
}
