// One tiny interface over two drivers: real Postgres (prod, DATABASE_URL) or in-process PGlite (local dev/tests).
// db.query(sql, params) -> { rows }   db.tx(async q => ...) runs fn inside BEGIN/COMMIT with rollback on throw.
import pg from 'pg';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            BIGINT PRIMARY KEY,
  username      TEXT,
  first_name    TEXT,
  balance       BIGINT NOT NULL CHECK (balance >= 0),
  last_bonus_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS games (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id),
  bet        BIGINT NOT NULL CHECK (bet > 0),
  mines      INT[]  NOT NULL,
  revealed   INT[]  NOT NULL DEFAULT '{}',
  status     TEXT   NOT NULL CHECK (status IN ('active','busted','cashed')),
  mult_x100  INT    NOT NULL DEFAULT 0,
  payout     BIGINT NOT NULL DEFAULT 0,
  seed       TEXT   NOT NULL,
  seed_hash  TEXT   NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ
);
-- the anti double-play guarantee: at most one active round per user, enforced by the DB itself
CREATE UNIQUE INDEX IF NOT EXISTS one_active_game ON games(user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS games_user_recent ON games(user_id, id DESC);
CREATE TABLE IF NOT EXISTS ledger (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  game_id       BIGINT REFERENCES games(id),
  kind          TEXT   NOT NULL CHECK (kind IN ('signup','bet','win','bonus')),
  amount        BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id DESC);

-- v2 (game hub): additive only, so the Mines-only deploy keeps working on the same DB
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by BIGINT;
ALTER TABLE games ADD COLUMN IF NOT EXISTS game TEXT NOT NULL DEFAULT 'mines';
ALTER TABLE games ADD COLUMN IF NOT EXISTS data JSONB NOT NULL DEFAULT '{}';
ALTER TABLE games ADD COLUMN IF NOT EXISTS rid TEXT;
ALTER TABLE games ALTER COLUMN mines DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS games_rid ON games(user_id, rid) WHERE rid IS NOT NULL;
CREATE INDEX IF NOT EXISTS games_user_game ON games(user_id, game, id DESC);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%referral%') THEN
    ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
    ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('signup','bet','win','bonus','referral'));
  END IF;
END $$;

-- v3 (release 2-1): daily streak, rescue bonus, acquisition source, staged referrals
ALTER TABLE users ADD COLUMN IF NOT EXISTS bonus_streak INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_rescue_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS source TEXT;
CREATE TABLE IF NOT EXISTS referrals (
  invitee      BIGINT PRIMARY KEY REFERENCES users(id),
  inviter      BIGINT NOT NULL REFERENCES users(id),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','expired')),
  signup_paid  BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS referrals_inviter ON referrals(inviter, created_at DESC);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%rescue%') THEN
    ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
    ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('signup','bet','win','bonus','referral','welcome','rescue'));
  END IF;
END $$;

-- v4: coin packs paid with Telegram Stars
CREATE TABLE IF NOT EXISTS purchases (
  id               BIGSERIAL PRIMARY KEY,
  user_id          BIGINT NOT NULL REFERENCES users(id),
  pack             TEXT NOT NULL,
  stars            INT NOT NULL CHECK (stars > 0),
  coins            BIGINT NOT NULL CHECK (coins > 0),
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','refunded')),
  invoice_link     TEXT,
  charge_id        TEXT UNIQUE,
  coins_taken_back BIGINT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at          TIMESTAMPTZ,
  refunded_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS purchases_user ON purchases(user_id, id DESC);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%refund%') THEN
    ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
    ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('signup','bet','win','bonus','referral','welcome','rescue','purchase','refund'));
  END IF;
END $$;

-- v5: the language the player picked (fa / en); NULL until they choose, so the bot and the app ask once
ALTER TABLE users ADD COLUMN IF NOT EXISTS lang TEXT;

-- v6: coin packs paid with crypto (gateway transaction id = tid, our own id for it = fid)
CREATE TABLE IF NOT EXISTS crypto_payments (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id),
  pack       TEXT NOT NULL,
  network    TEXT NOT NULL,
  usd_cents  INT NOT NULL CHECK (usd_cents > 0),
  coins      BIGINT NOT NULL CHECK (coins > 0),
  fid        TEXT NOT NULL UNIQUE,
  tid        TEXT NOT NULL,
  wallet     TEXT NOT NULL,
  wallet_qr  TEXT,
  amount_pay TEXT,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid')),
  paid_usd   TEXT,
  raw        TEXT,
  checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS crypto_payments_user ON crypto_payments(user_id, id DESC);
CREATE INDEX IF NOT EXISTS crypto_payments_tid ON crypto_payments(tid);

-- v7: real money in US dollars (cents). users.balance becomes the cash balance; users.bonus holds locked bonus money.
-- Every ledger row says which wallet it moved. Coins are retired: the switch below runs once, archives every coin
-- balance (plus the bet of any round left open) in coin_archive, closes those rounds and zeroes the balances, so no
-- coin ever turns into a dollar. What to give coin buyers is a separate, deliberate step (scripts/coin-buyers.js).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%bonus_grant%') THEN
    ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
    ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('signup','bet','win','bonus','referral','welcome','rescue','purchase','refund',
      'deposit','bonus_grant','bonus_convert','bonus_forfeit','coin_switch'));
  END IF;
END $$;
ALTER TABLE ledger ADD COLUMN IF NOT EXISTS wallet TEXT NOT NULL DEFAULT 'cash' CHECK (wallet IN ('cash','bonus'));
ALTER TABLE games ADD COLUMN IF NOT EXISTS bet_bonus BIGINT NOT NULL DEFAULT 0 CHECK (bet_bonus >= 0);
ALTER TABLE games ADD COLUMN IF NOT EXISTS coin_era BOOLEAN NOT NULL DEFAULT false; -- true = played with coins, never shown as dollars
CREATE TABLE IF NOT EXISTS bonuses (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id),
  kind           TEXT NOT NULL CHECK (kind IN ('first_deposit','referral','coin_buyer')),
  amount         BIGINT NOT NULL CHECK (amount > 0),
  wager_required BIGINT NOT NULL,
  wagered        BIGINT NOT NULL DEFAULT 0,
  max_bet        BIGINT NOT NULL,
  max_convert    BIGINT NOT NULL,
  converted      BIGINT,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','expired','cancelled','spent')),
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at       TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_bonus ON bonuses(user_id) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS one_first_deposit_bonus ON bonuses(user_id) WHERE kind = 'first_deposit';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='bonus') THEN
    CREATE TABLE coin_archive AS
      SELECT u.id AS user_id, u.balance + COALESCE((SELECT SUM(g.bet) FROM games g WHERE g.user_id = u.id AND g.status = 'active'), 0) AS coins,
        (SELECT COALESCE(SUM(p.stars), 0) FROM purchases p WHERE p.user_id = u.id AND p.status = 'paid')::int AS stars_paid,
        (SELECT COALESCE(SUM(c.usd_cents), 0) FROM crypto_payments c WHERE c.user_id = u.id AND c.status = 'paid')::int AS crypto_usd_cents,
        now() AS archived_at
      FROM users u;
    UPDATE games SET status = 'busted', ended_at = now(), data = data || '{"closedBy":"usd-switch"}' WHERE status = 'active';
    UPDATE games SET coin_era = true;
    INSERT INTO ledger (user_id, kind, wallet, amount, balance_after) SELECT id, 'coin_switch', 'cash', -balance, 0 FROM users WHERE balance <> 0;
    UPDATE users SET balance = 0;
    ALTER TABLE users ADD COLUMN bonus BIGINT NOT NULL DEFAULT 0 CHECK (bonus >= 0);
  END IF;
END $$;

-- v8: withdrawals (lib/payouts.js). amount_cents left the cash balance; the player receives amount_cents - fee_cents.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%withdraw%') THEN
    ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
    ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('signup','bet','win','bonus','referral','welcome','rescue','purchase','refund',
      'deposit','bonus_grant','bonus_convert','bonus_forfeit','coin_switch','withdraw','withdraw_return'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS withdrawals (
  id              BIGSERIAL PRIMARY KEY,
  user_id         BIGINT NOT NULL REFERENCES users(id),
  network         TEXT NOT NULL,
  wallet          TEXT NOT NULL,
  amount_cents    BIGINT NOT NULL CHECK (amount_cents > 0),
  fee_cents       BIGINT NOT NULL CHECK (fee_cents >= 0 AND fee_cents < amount_cents),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','unknown','rejected','cancelled')),
  rid             TEXT,
  gateway_message TEXT,
  attempts        INT NOT NULL DEFAULT 0,
  decided_by      BIGINT,
  decided_at      TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals(user_id, id DESC);
CREATE INDEX IF NOT EXISTS withdrawals_wallet ON withdrawals(wallet);
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_rid ON withdrawals(user_id, rid) WHERE rid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS one_open_withdrawal ON withdrawals(user_id) WHERE status IN ('pending','sending','failed','unknown');

-- v9: admin dashboard (lib/admin). Admins and their sessions, an append-only audit log, activity events,
-- admin balance changes (who, why, which operation), bulk rewards and Telegram campaigns.
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','restricted'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bot_blocked_at TIMESTAMPTZ;
ALTER TABLE ledger ADD COLUMN IF NOT EXISTS admin_id BIGINT;
ALTER TABLE ledger ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE ledger ADD COLUMN IF NOT EXISTS op_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ledger_op_once ON ledger(op_id, user_id, wallet) WHERE op_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ledger_recent ON ledger(created_at DESC);
CREATE INDEX IF NOT EXISTS ledger_kind_time ON ledger(kind, created_at);
CREATE INDEX IF NOT EXISTS games_time ON games(created_at);
CREATE INDEX IF NOT EXISTS users_created ON users(created_at);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%admin_grant%') THEN
    ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
    ALTER TABLE ledger ADD CONSTRAINT ledger_kind_check CHECK (kind IN ('signup','bet','win','bonus','referral','welcome','rescue','purchase','refund',
      'deposit','bonus_grant','bonus_convert','bonus_forfeit','coin_switch','withdraw','withdraw_return','admin_grant','admin_deduct'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bonuses_kind_check' AND pg_get_constraintdef(oid) LIKE '%admin%') THEN
    ALTER TABLE bonuses DROP CONSTRAINT IF EXISTS bonuses_kind_check;
    ALTER TABLE bonuses ADD CONSTRAINT bonuses_kind_check CHECK (kind IN ('first_deposit','referral','coin_buyer','admin'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS events (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL,
  type       TEXT NOT NULL,
  game       TEXT,
  game_id    BIGINT,
  meta       JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_time ON events(created_at);
CREATE INDEX IF NOT EXISTS events_user ON events(user_id, created_at);
CREATE INDEX IF NOT EXISTS events_type ON events(type, created_at);
CREATE TABLE IF NOT EXISTS admins (
  telegram_id BIGINT PRIMARY KEY,
  role        TEXT NOT NULL CHECK (role IN ('owner','admin','analyst')),
  name        TEXT,
  active      BOOLEAN NOT NULL DEFAULT true,
  added_by    BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin_login_tokens (
  token_hash TEXT PRIMARY KEY,
  admin_id   BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_id   BIGINT NOT NULL,
  csrf       TEXT NOT NULL,
  ip         TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin_audit (
  id             BIGSERIAL PRIMARY KEY,
  admin_id       BIGINT,
  action         TEXT NOT NULL,
  target_type    TEXT,
  target_id      TEXT,
  status         TEXT NOT NULL CHECK (status IN ('ok','failed','denied')),
  reason         TEXT,
  before         JSONB,
  after          JSONB,
  correlation_id TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_time ON admin_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_target ON admin_audit(target_type, target_id);
-- the audit log is append-only: the database itself refuses to change or delete a row
CREATE OR REPLACE FUNCTION admin_audit_frozen() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'admin_audit is append-only'; END $f$;
DROP TRIGGER IF EXISTS admin_audit_frozen ON admin_audit;
CREATE TRIGGER admin_audit_frozen BEFORE UPDATE OR DELETE ON admin_audit FOR EACH ROW EXECUTE FUNCTION admin_audit_frozen();
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_by BIGINT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES ('tracking_started', to_jsonb(now())) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS bulk_ops (
  id           BIGSERIAL PRIMARY KEY,
  idem_key     TEXT NOT NULL UNIQUE,
  admin_id     BIGINT NOT NULL,
  wallet       TEXT NOT NULL CHECK (wallet IN ('cash','bonus')),
  amount       BIGINT NOT NULL CHECK (amount > 0),
  reason       TEXT NOT NULL,
  audience     JSONB NOT NULL,
  status       TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','cancelled')),
  total        INT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS bulk_op_items (
  op_id   BIGINT NOT NULL REFERENCES bulk_ops(id),
  user_id BIGINT NOT NULL,
  status  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','skipped','cancelled')),
  error   TEXT,
  done_at TIMESTAMPTZ,
  PRIMARY KEY (op_id, user_id)
);
CREATE TABLE IF NOT EXISTS campaigns (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  text         TEXT NOT NULL,
  media_type   TEXT CHECK (media_type IN ('photo','video')),
  media_url    TEXT,
  buttons      JSONB NOT NULL DEFAULT '[]',
  audience     JSONB NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','done','cancelled')),
  scheduled_at TIMESTAMPTZ,
  created_by   BIGINT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS campaign_recipients (
  campaign_id BIGINT NOT NULL REFERENCES campaigns(id),
  user_id     BIGINT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','blocked','cancelled')),
  error       TEXT,
  attempts    INT NOT NULL DEFAULT 0,
  next_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ,
  PRIMARY KEY (campaign_id, user_id)
);
CREATE INDEX IF NOT EXISTS campaign_recipients_queue ON campaign_recipients(campaign_id, status, next_at);
CREATE TABLE IF NOT EXISTS campaign_clicks (
  campaign_id BIGINT NOT NULL,
  user_id     BIGINT NOT NULL,
  button      INT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, user_id, button)
);

-- v10: free demo mode. Demo coins are play money: their own balance (users.coins, in hundredths like cents, so
-- 100000 = 1,000 coins), never in the ledger, never convertible. A round played with them is games.demo = true and is
-- left out of every money figure, withdrawal rule and referral check (like coin_era rounds). users.mode is the wallet
-- the player is betting from right now.
ALTER TABLE users ADD COLUMN IF NOT EXISTS coins BIGINT NOT NULL DEFAULT 100000 CHECK (coins >= 0);
ALTER TABLE users ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'real' CHECK (mode IN ('real','demo'));
ALTER TABLE games ADD COLUMN IF NOT EXISTS demo BOOLEAN NOT NULL DEFAULT false;

-- v11: web sign-in for the admin dashboard. An admin may have a username + password (scrypt hash) besides the bot link.
-- Admins without Telegram get a negative id (admins.telegram_id < 0) so they never match a real Telegram account.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS login TEXT;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS pass_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS admins_login ON admins (lower(login)) WHERE login IS NOT NULL;
`;

async function makePg(url) {
  const pool = new pg.Pool({ connectionString: url, max: 3, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } });
  pg.types.setTypeParser(20, Number); // BIGINT -> number (cents stay far below 2^53)
  return {
    query: (sql, p) => pool.query(sql, p),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await fn((sql, p) => c.query(sql, p));
        await c.query('COMMIT');
        return r;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
      finally { c.release(); }
    },
    // DDL takes AccessExclusive locks; parallel cold starts running it next to live transactions deadlocked (40P01).
    // So: one migrator at a time (advisory lock on a dedicated connection).
    async exec(sql) {
      const c = await pool.connect();
      try { await c.query('SELECT pg_advisory_lock(727274)'); await c.query(sql); }
      finally { await c.query('SELECT pg_advisory_unlock(727274)').catch(() => {}); c.release(); }
    },
  };
}

async function makePglite() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(process.env.PGLITE_DIR || undefined); // shortcut: in-memory unless PGLITE_DIR set; dev only
  const fix = r => ({ rows: r.rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v]))) });
  return {
    query: async (sql, p) => fix(await db.query(sql, p)),
    tx: fn => db.transaction(t => fn(async (sql, p) => fix(await t.query(sql, p)))),
    exec: sql => db.exec(sql),
  };
}

let ready;
export function getDb() {
  ready ??= (async () => {
    const db = process.env.DATABASE_URL ? await makePg(process.env.DATABASE_URL) : await makePglite();
    // fast path: schema already at the latest version -> run no DDL at all on this cold start
    const { rows: [v] } = await db.query(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='bonus')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='ledger' AND column_name='wallet')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='games' AND column_name='coin_era')
      AND EXISTS (SELECT 1 FROM pg_indexes WHERE indexname='one_first_deposit_bonus')
      AND EXISTS (SELECT 1 FROM pg_indexes WHERE indexname='one_open_withdrawal')
      AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='campaign_clicks')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='games' AND column_name='demo')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='mode')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='admins' AND column_name='pass_hash')
      AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%admin_grant%') AS current`);
    if (!v.current) await db.exec(SCHEMA);
    return db;
  })().catch(e => { ready = undefined; throw e; });
  return ready;
}
