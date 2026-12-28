import { errors } from 'oidc-provider';

export function openOAuthAdapter(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS oauth_records (
    model TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, expires_at INTEGER,
    uid TEXT GENERATED ALWAYS AS (json_extract(payload, '$.uid')),
    grant_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.grantId')),
    PRIMARY KEY (model, id)
  );
  CREATE INDEX IF NOT EXISTS oauth_records_uid ON oauth_records(model, uid) WHERE uid IS NOT NULL;
  CREATE INDEX IF NOT EXISTS oauth_records_grant ON oauth_records(model, grant_id) WHERE grant_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS oauth_records_expiry ON oauth_records(expires_at) WHERE expires_at IS NOT NULL;`);

  const now = () => Math.floor(Date.now() / 1000);
  const active = '(expires_at IS NULL OR expires_at > ?)';
  const find = db.prepare(`SELECT payload FROM oauth_records WHERE model = ? AND id = ? AND ${active}`);
  const findByUid = db.prepare(`SELECT payload FROM oauth_records WHERE model = ? AND uid = ? AND ${active}`);
  const prune = db.prepare('DELETE FROM oauth_records WHERE expires_at <= ?');
  const upsert = db.prepare(`INSERT INTO oauth_records (model, id, payload, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(model, id) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at`);
  const consume = db.prepare(`UPDATE oauth_records SET payload = json_set(payload, '$.consumed', ?)
    WHERE model = ? AND id = ? AND ${active} AND json_extract(payload, '$.consumed') IS NULL`);
  const destroy = db.prepare('DELETE FROM oauth_records WHERE model = ? AND id = ?');
  const revoke = db.prepare('DELETE FROM oauth_records WHERE model = ? AND grant_id = ?');
  const decode = (row) => row && JSON.parse(row.payload);

  return (model) => ({
    upsert(id, payload, expiresIn) {
      const time = now();
      prune.run(time);
      upsert.run(model, id, JSON.stringify(payload), Number.isFinite(expiresIn) ? time + expiresIn : null);
    },
    find: (id) => decode(find.get(model, id, now())),
    findByUid: (uid) => decode(findByUid.get(model, uid, now())),
    consume(id) {
      const time = now();
      if (!consume.run(time, model, id, time).changes) throw new errors.InvalidGrant('Grant source has already been used or expired');
    },
    destroy: (id) => destroy.run(model, id),
    revokeByGrantId: (grantId) => revoke.run(model, grantId),
  });
}
