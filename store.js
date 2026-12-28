import { mkdirSync } from 'node:fs';
import { openPlanStore } from './plan.js';
import { openSessions } from './sessions.js';
import { openOAuthAdapter } from './oauth-store.js';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const categories = ['perfil', 'projeto', 'outro'];

const stopWords = new Set(
  'a ao aos as com como da das de do dos e em eu foi la me meu meus minha minhas na nas no nos o os ou para pela pelas pelo pelos posso qual quaisquer quais que quem se sem ser sobre tem tenho um uma voce'.split(' '),
);
const pageSize = 1200;

function textChunks(body) {
  const chunks = [];
  let current = '';
  for (const paragraph of body.split(/\n\s*\n/u)) {
    for (const fragment of paragraph.match(/[\s\S]{1,1200}(?:\s|$)|[\s\S]{1,1200}/gu) ?? []) {
      const text = fragment.trim();
      if (!text) continue;
      if (current.length + text.length + 2 > pageSize && current) {
        chunks.push(current);
        current = '';
      }
      current = current ? [current, text].join('\n\n') : text;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function queryTerms(query) {
  const words = query.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const keywords = words.filter((word) => !stopWords.has(word));
  return [...new Set(keywords.length ? keywords : words)].slice(0, 20);
}

export function openStore(path, { readOnly = false } = {}) {
  if (!readOnly && path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { readOnly });
  db.exec('PRAGMA busy_timeout = 5000');
  if (!readOnly) db.exec(`
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('perfil', 'projeto', 'outro')),
      body TEXT NOT NULL,
      source TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
      note_id UNINDEXED, chunk UNINDEXED, title, body,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    INSERT INTO search_index(search_index, rank) VALUES ('secure-delete', 1);
  `);

  const get = db.prepare('SELECT * FROM notes WHERE id = ?');
  const insert = db.prepare('INSERT INTO notes (title, category, body, source, updatedAt) VALUES (?, ?, ?, ?, ?) RETURNING id');
  const update = db.prepare('UPDATE notes SET title = ?, category = ?, body = ?, source = ?, updatedAt = ?, version = version + 1 WHERE id = ? AND version = ? RETURNING id');
  const deleteNote = db.prepare('DELETE FROM notes WHERE id = ? AND version = ? RETURNING id');
  const deleteIndex = db.prepare('DELETE FROM search_index WHERE note_id = ?');
  const index = db.prepare('INSERT INTO search_index (note_id, chunk, title, body) VALUES (?, ?, ?, ?)');
  const list = db.prepare(`
    SELECT id, title, category, source, updatedAt FROM notes
    WHERE (? IS NULL OR category = ?) ORDER BY updatedAt DESC, id DESC LIMIT ? OFFSET ?
  `);
  const search = db.prepare(`
    SELECT notes.id, notes.title, notes.category, notes.source, notes.updatedAt,
           search_index.chunk, search_index.body AS excerpt
    FROM search_index JOIN notes ON notes.id = search_index.note_id
    WHERE search_index MATCH ? AND (? IS NULL OR notes.category = ?)
    ORDER BY bm25(search_index, 0, 0, 4, 1), notes.updatedAt DESC, notes.id DESC LIMIT ?
  `);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    documents: readOnly ? undefined : {
      list: () => db.prepare('SELECT id, title, createdAt FROM documents ORDER BY id DESC').all(),
      get: (id) => db.prepare('SELECT * FROM documents WHERE id = ?').get(id),
      create: ({ title, body }) => db.prepare('INSERT INTO documents (title, body, createdAt) VALUES (?, ?, ?) RETURNING id, title, createdAt')
        .get(title, body, new Date().toISOString()),
      update: (id, { title, body }) => db.prepare('UPDATE documents SET title = ?, body = ? WHERE id = ? RETURNING *')
        .get(title, body, id),
      remove: (id) => db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes > 0,
    },
    sessions: readOnly ? undefined : openSessions(db),
    plans: readOnly ? undefined : openPlanStore(db),
    oauthAdapter: readOnly ? undefined : () => openOAuthAdapter(db),
    get: (id) => get.get(id),
    list: ({ category = null, limit = 50, offset = 0 } = {}) => list.all(category, category, limit, offset),
    search({ query, category = null, limit = 8 }) {
      const terms = queryTerms(query);
      if (terms.length === 0) return [];
      const match = terms.map((word) => `"${word}"`).join(' OR ');
      return search.all(match, category, category, limit);
    },
    save(note, id, version) {
      return transaction(() => {
        const values = [note.title, note.category, note.body, note.source, new Date().toISOString()];
        const saved = id === undefined ? insert.get(...values) : update.get(...values, id, version);
        if (!saved) return undefined;
        deleteIndex.run(saved.id);
        textChunks(note.body).forEach((chunk, position) => index.run(saved.id, position + 1, note.title, chunk));
        return get.get(saved.id);
      });
    },
    delete(id, version) {
      return transaction(() => {
        if (!deleteNote.get(id, version)) return false;
        deleteIndex.run(id);
        return true;
      });
    },
    export: () => db.prepare('SELECT * FROM notes ORDER BY id').all(),
    close: () => db.close(),
  };
}
