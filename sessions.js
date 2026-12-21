import { createHash, randomBytes, randomUUID } from 'node:crypto';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const browserLifetime = 365 * 24 * 60 * 60 * 1000;

export function sessionExpiry(now) {
  const date = new Date(now);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 3);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime();
}

export function openSessions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS device_sessions (
    id TEXT PRIMARY KEY, secret_hash TEXT UNIQUE NOT NULL, key_id TEXT NOT NULL,
    user_agent TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remembered_browsers (
    device TEXT PRIMARY KEY REFERENCES device_sessions(id) ON DELETE CASCADE,
    browser_hash TEXT UNIQUE NOT NULL, expires_at INTEGER NOT NULL
  )`);
  const find = db.prepare('SELECT id, key_id, last_seen, expires_at FROM device_sessions WHERE secret_hash = ? AND expires_at > ?');
  const touch = db.prepare('UPDATE device_sessions SET last_seen = ? WHERE id = ?');
  const insert = db.prepare('INSERT INTO device_sessions VALUES (?, ?, ?, ?, ?, ?, ?)');
  const remove = db.prepare('DELETE FROM device_sessions WHERE id = ?');
  const prune = db.prepare(`DELETE FROM device_sessions WHERE expires_at <= ?
    AND id NOT IN (SELECT device FROM remembered_browsers WHERE expires_at > ?)`);
  const remember = db.prepare(`INSERT INTO remembered_browsers VALUES (?, ?, ?)
    ON CONFLICT(device) DO UPDATE SET browser_hash = excluded.browser_hash, expires_at = excluded.expires_at`);
  const resume = db.prepare(`UPDATE device_sessions SET secret_hash = ?, user_agent = ?, created_at = ?, last_seen = ?, expires_at = ?
    WHERE key_id = ? AND expires_at <= ? AND id = (
      SELECT device FROM remembered_browsers WHERE browser_hash = ? AND expires_at > ?
    ) RETURNING id`);
  const signOut = db.prepare('UPDATE device_sessions SET expires_at = 0 WHERE id = ? AND secret_hash = ?');
  const list = db.prepare(`SELECT id, key_id, user_agent, created_at, last_seen, expires_at
    FROM device_sessions WHERE expires_at > ? ORDER BY last_seen DESC, created_at DESC, id`);
  return {
    find(secret, now) {
      const row = find.get(digest(secret), now);
      if (row && now - row.last_seen >= 60_000) touch.run(now, row.id);
      return row;
    },
    create(keyId, agent, now, browser) {
      prune.run(now, now);
      const secret = randomBytes(32).toString('base64url');
      const expires = sessionExpiry(now);
      const hash = digest(secret);
      const restored = browser && resume.get(hash, agent, now, now, expires, keyId, now, digest(browser), now);
      const id = restored?.id ?? randomUUID();
      if (!restored) insert.run(id, hash, keyId, agent, now, now, expires);
      return { id, secret, expires };
    },
    remember: (id, browser, expires) => remember.run(id, digest(browser), expires),
    signOut: (id, secret) => signOut.run(id, digest(secret)),
    pruneKeys(ids) {
      db.prepare(`DELETE FROM device_sessions WHERE key_id NOT IN (${ids.map(() => '?').join(',')})`).run(...ids);
      const now = Date.now();
      prune.run(now, now);
    },
    list: (now) => list.all(now),
    remove: (id) => remove.run(id),
  };
}

export function deviceSessions(store, tokens, { secure, port, adminToken, masterToken }) {
  const keys = tokens.map((token, index) => {
    const name = token === masterToken ? 'RAG_MASTER_TOKEN'
      : token === adminToken ? 'RAG_ADMIN_TOKEN'
      : `RAG_ADMIN_TOKENS[${index + (adminToken ? 0 : 1)}]`;
    return { id: digest(token), label: `${name} · ••••${token.slice(-4)}` };
  });
  store.pruneKeys(keys.map(({ id }) => id));
  const cookie = secure ? '__Host-sherlock-session' : `sherlock-session-${port}`;
  const browserCookie = secure ? '__Host-sherlock-browser' : `sherlock-browser-${port}`;
  const options = { httpOnly: true, secure, sameSite: 'strict', path: secure ? '/' : '/api' };

  function readCookie(req, name) {
    const prefix = name + '=';
    const value = req.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
  }

  function current(req) {
    const secret = readCookie(req, cookie);
    return secret && store.find(secret, Date.now());
  }

  function rememberBrowser(res, device) {
    const browser = randomBytes(32).toString('base64url');
    const expires = Date.now() + browserLifetime;
    store.remember(device, browser, expires);
    res.cookie(browserCookie, browser, { ...options, expires: new Date(expires) });
  }

  return {
    identify(req, res) {
      const session = current(req);
      if (!session) return -1;
      res.locals.device = session.id;
      return keys.findIndex(({ id }) => id === session.key_id);
    },
    register(api) {
      api.post('/session', (req, res) => {
        if (!req.get('authorization')) return res.status(401).json({ error: 'Informe a chave de administração.' });
        const key = keys[res.locals.credentialIndex];
        const previous = current(req);
        if (previous?.key_id !== key.id) {
          const { id, secret, expires } = store.create(key.id, (req.get('user-agent') || '').slice(0, 512),
            Date.now(), readCookie(req, browserCookie));
          if (previous) store.remove(previous.id);
          res.cookie(cookie, secret, { ...options, expires: new Date(expires) });
          rememberBrowser(res, id);
        }
        return res.sendStatus(204);
      });
      api.get('/session', (_req, res) => res.sendStatus(204));
      api.delete('/session', (req, res) => {
        const device = res.locals.device ?? current(req)?.id;
        if (device && store.signOut(device, readCookie(req, cookie)).changes) rememberBrowser(res, device);
        res.clearCookie(cookie, options).sendStatus(204);
      });
      api.get('/devices', (_req, res) => res.json(store.list(Date.now()).flatMap((row) => {
        const key = keys.find(({ id }) => id === row.key_id);
        return key ? [{
          id: row.id, current: row.id === res.locals.device, agent: row.user_agent,
          key: key.label, createdAt: row.created_at, lastSeen: row.last_seen, expiresAt: row.expires_at,
        }] : [];
      })));
      api.delete('/devices/:id', (req, res) => {
        store.remove(req.params.id);
        if (req.params.id === res.locals.device) res.clearCookie(cookie, options);
        res.sendStatus(204);
      });
    },
  };
}
