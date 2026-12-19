import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { categories, openStore } from './store.js';

const [action, value, filter] = process.argv.slice(2);
const path = process.env.RAG_DB || fileURLToPath(new URL('./data/memoria.sqlite', import.meta.url));

if (!existsSync(path)) {
  console.error('Abra o painel para criar a base local.');
  process.exitCode = 1;
} else if (
  (action === 'buscar' && value?.trim() && (!filter || categories.includes(filter))) ||
  (action === 'listar' && (!value || categories.includes(value))) ||
  (action === 'ler' && Number.isSafeInteger(Number(value)) && Number(value) > 0)
) {
  const store = openStore(path, { readOnly: true });
  try {
    const result = action === 'buscar' ? store.search({ query: value, category: filter })
      : action === 'listar' ? store.list({ category: value, limit: 20 })
      : store.get(Number(value));
    console.log(JSON.stringify(result ?? null, null, 2));
  } finally {
    store.close();
  }
} else {
  console.error('Uso: npm run memoria -- buscar "termos" [perfil|projeto|outro], listar [categoria] ou ler ID');
  process.exitCode = 1;
}
