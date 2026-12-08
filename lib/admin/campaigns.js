// Telegram campaigns: compose, pick an audience, test, send in batches, report.
//
// No queue or worker: recipients are saved when a campaign starts, and each "tick" sends the next batch within a time
// budget (Telegram allows about 30 messages a second; we stay under 25). Ticks come from the open dashboard and from
// the cron endpoint, so a campaign resumes on its own after a restart or deploy.
// No duplicates: a recipient is claimed before sending. Only answers where Telegram clearly did not deliver are
// retried (429 rate limit, 5xx). A timeout or lost connection may have delivered, so it is marked failed, never resent.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError, track } from '../core.js';
import { audienceIds, parseAudience } from './audience.js';
import { audit } from './audit.js';

const RATE_MS = 40, BATCH = 25, MAX_ATTEMPTS = 3, STUCK = `interval '2 minutes'`;

// ---------- Telegram ----------
export async function tgSend(method, body) {
  let r;
  try {
    r = await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
  } catch (e) { return { ok: false, unknown: true, desc: e.name === 'TimeoutError' ? 'Telegram did not answer in time' : 'Connection failed' }; }
  const j = await r.json().catch(() => null);
  if (!j) return { ok: false, unknown: r.status >= 500, code: r.status, desc: `HTTP ${r.status}` };
  return j.ok ? { ok: true, result: j.result } : { ok: false, code: j.error_code ?? r.status, desc: String(j.description ?? '').slice(0, 200), retryAfter: j.parameters?.retry_after };
}
const BLOCKED = /blocked by the user|user is deactivated|chat not found|bot can't initiate|PEER_ID_INVALID/i;

// ---------- validation ----------
const httpsUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && u.length <= 500; } catch { return false; } };
export function parseCampaign(b = {}) {
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length < 1 || name.length > 80) throw new HttpError(400, 'Give the campaign a name (up to 80 characters)');
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  const mediaType = b.mediaType === 'photo' || b.mediaType === 'video' ? b.mediaType : null;
  if (!text) throw new HttpError(400, 'Write the message');
  if (text.length > (mediaType ? 1024 : 4096)) throw new HttpError(400, mediaType ? 'A caption can be at most 1024 characters' : 'A message can be at most 4096 characters');
  const mediaUrl = mediaType ? String(b.mediaUrl ?? '').trim() : null;
  if (mediaType && !httpsUrl(mediaUrl)) throw new HttpError(400, 'The picture or video needs an https:// link');
  const buttons = Array.isArray(b.buttons) ? b.buttons : [];
  if (buttons.length > 6) throw new HttpError(400, 'At most 6 buttons');
  const clean = buttons.map(x => {
    const t = typeof x?.text === 'string' ? x.text.trim() : '';
    if (!t || t.length > 40) throw new HttpError(400, 'Each button needs a label of up to 40 characters');
    if (x.app) return { text: t, app: true };
    if (!httpsUrl(x.url)) throw new HttpError(400, `The button "${t}" needs an https:// link`);
    return { text: t, url: x.url };
  });
  let scheduledAt = null;
  if (b.scheduledAt) {
    const d = new Date(b.scheduledAt);
    if (Number.isNaN(d.getTime()) || d < Date.now() - 60e3 || d > Date.now() + 90 * 864e5) throw new HttpError(400, 'Pick a time in the next 90 days');
    scheduledAt = d.toISOString();
  }
  return { name, text, mediaType, mediaUrl, buttons: clean, audience: parseAudience(b.audience ?? {}), scheduledAt };
}

// ---------- click tracking ----------
const secret = () => process.env.CLICK_SECRET || createHmac('sha256', String(process.env.BOT_TOKEN ?? 'dev')).update('campaign-clicks').digest('hex');
const sign = s => createHmac('sha256', secret()).update(s).digest('base64url').slice(0, 22);
export const clickToken = (cid, uid, btn) => { const s = `${cid}.${uid}.${btn}`; return `${Buffer.from(s).toString('base64url')}.${sign(s)}`; };
export async function click(db, token) {
  const [a, mac] = String(token).split('.');
  let s;
  try { s = Buffer.from(a, 'base64url').toString(); } catch { return null; }
  if (!/^\d{1,15}\.-?\d{1,15}\.\d$/.test(s) || !mac) return null;
  const ok = sign(s);
  if (ok.length !== mac.length || !timingSafeEqual(Buffer.from(ok), Buffer.from(mac))) return null;
  const [cid, uid, btn] = s.split('.').map(Number);
  const { rows: [c] } = await db.query('SELECT buttons FROM campaigns WHERE id=$1', [cid]);
  const url = c?.buttons?.[btn]?.url;
  if (!url) return null;
  const { rows } = await db.query(`INSERT INTO campaign_clicks (campaign_id, user_id, button) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1`, [cid, uid, btn]);
  if (rows.length) await track(db.query, uid, 'campaign_clicked', { meta: { campaign: cid, button: btn } }).catch(() => {});
  return url;
}

// ---------- the message ----------
function payload(c, chatId, origin, uid) {
  const keyboard = (c.buttons ?? []).map((b, i) => [b.app
    ? { text: b.text, web_app: { url: origin ? `${origin}/index.html` : 'https://example.invalid' } }
    : { text: b.text, url: uid == null || !origin ? b.url : `${origin}/c/${clickToken(c.id, uid, i)}` }]);
  const base = { chat_id: chatId, ...(keyboard.length && { reply_markup: { inline_keyboard: keyboard } }) };
  if (c.media_type === 'photo') return ['sendPhoto', { ...base, photo: c.media_url, caption: c.text }];
  if (c.media_type === 'video') return ['sendVideo', { ...base, video: c.media_url, caption: c.text }];
  return ['sendMessage', { ...base, text: c.text, link_preview_options: { is_disabled: true } }];
}
const row = c => ({
  id: Number(c.id), name: c.name, text: c.text, mediaType: c.media_type, mediaUrl: c.media_url, buttons: c.buttons, audience: c.audience,
  status: c.status, scheduledAt: c.scheduled_at, createdBy: Number(c.created_by), createdAt: c.created_at, startedAt: c.started_at, finishedAt: c.finished_at,
});

// ---------- CRUD ----------
export async function saveDraft(db, admin, id, body, rid) {
  const c = parseCampaign(body);
  return db.tx(async q => {
    let r;
    if (id) {
      ({ rows: [r] } = await q(`UPDATE campaigns SET name=$2, text=$3, media_type=$4, media_url=$5, buttons=$6, audience=$7, scheduled_at=$8, status='draft'
        WHERE id=$1 AND status IN ('draft','scheduled') RETURNING *`, [id, c.name, c.text, c.mediaType, c.mediaUrl, JSON.stringify(c.buttons), JSON.stringify(c.audience), c.scheduledAt]));
      if (!r) throw new HttpError(409, 'Only a draft can be edited');
    } else {
      ({ rows: [r] } = await q(`INSERT INTO campaigns (name, text, media_type, media_url, buttons, audience, scheduled_at, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [c.name, c.text, c.mediaType, c.mediaUrl, JSON.stringify(c.buttons), JSON.stringify(c.audience), c.scheduledAt, admin.id]));
    }
    await audit(q, { admin: admin.id, action: id ? 'campaign.edit' : 'campaign.create', targetType: 'campaign', targetId: r.id, after: { name: c.name, audience: c.audience }, rid });
    return row(r);
  });
}

export async function testSend(db, admin, id, origin) {
  const { rows: [c] } = await db.query('SELECT * FROM campaigns WHERE id=$1', [id]);
  if (!c) throw new HttpError(404, 'Campaign not found');
  const [method, body] = payload(c, admin.id, origin, null);
  const r = await tgSend(method, body);
  if (!r.ok) throw new HttpError(502, `Telegram refused the test: ${r.desc}. Open the bot and press Start first if you never have.`);
  return { ok: true };
}

// Start now, or at its scheduled time. Recipients are fixed at this moment.
export async function launch(db, admin, id, tz, rid) {
  return db.tx(async q => {
    const { rows: [c] } = await q(`SELECT * FROM campaigns WHERE id=$1 FOR UPDATE`, [id]);
    if (!c) throw new HttpError(404, 'Campaign not found');
    if (c.status !== 'draft' && c.status !== 'scheduled') throw new HttpError(409, 'This campaign was already sent');
    if (c.scheduled_at && new Date(c.scheduled_at) > new Date() && c.status === 'draft') {
      await q(`UPDATE campaigns SET status='scheduled' WHERE id=$1`, [id]);
      await audit(q, { admin: admin.id, action: 'campaign.schedule', targetType: 'campaign', targetId: id, after: { at: c.scheduled_at }, rid });
      return { status: 'scheduled' };
    }
    return start(q, c, tz, admin.id, rid);
  });
}
async function start(q, c, tz, adminId, rid) {
  const ids = await audienceIds(q, c.audience ?? {}, tz, { forMessages: true });
  await q(`INSERT INTO campaign_recipients (campaign_id, user_id) SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`, [c.id, ids]);
  await q(`UPDATE campaigns SET status=$2, started_at=now(), finished_at=$3 WHERE id=$1`, [c.id, ids.length ? 'sending' : 'done', ids.length ? null : new Date()]);
  await audit(q, { admin: adminId, action: 'campaign.launch', targetType: 'campaign', targetId: c.id, after: { recipients: ids.length, name: c.name }, rid });
  return { status: ids.length ? 'sending' : 'done', recipients: ids.length };
}

export async function cancel(db, admin, id, rid) {
  return db.tx(async q => {
    const { rows: [c] } = await q(`UPDATE campaigns SET status='cancelled', finished_at=now() WHERE id=$1 AND status IN ('draft','scheduled','sending') RETURNING *`, [id]);
    if (!c) throw new HttpError(409, 'This campaign has already finished');
    const { rows: [n] } = await q(`WITH x AS (UPDATE campaign_recipients SET status='cancelled' WHERE campaign_id=$1 AND status='pending' RETURNING 1) SELECT count(*) AS c FROM x`, [id]);
    await audit(q, { admin: admin.id, action: 'campaign.cancel', targetType: 'campaign', targetId: id, after: { notSent: Number(n.c) }, rid });
    return { status: 'cancelled' };
  });
}

// ---------- delivery ----------
export async function tick(db, origin, budgetMs = 7000) {
  const end = Date.now() + budgetMs;
  // scheduled campaigns whose time has come
  const { rows: due } = await db.query(`SELECT id FROM campaigns WHERE status='scheduled' AND scheduled_at <= now()`);
  for (const d of due) {
    await db.tx(async q => {
      const { rows: [c] } = await q(`SELECT * FROM campaigns WHERE id=$1 AND status='scheduled' FOR UPDATE`, [d.id]);
      if (c) await start(q, c, await timezone(q), null, 'cron');
    });
  }
  // a claim older than 2 minutes means the sender died mid-call: it may have been delivered, so it is not resent
  await db.query(`UPDATE campaign_recipients SET status='failed', error='Unknown: interrupted while sending (not retried)'
    WHERE status='sending' AND next_at < now() - ${STUCK}`);
  let sent = 0;
  outer: while (Date.now() < end) {
    const { rows: claimed } = await db.query(`UPDATE campaign_recipients r SET status='sending', attempts = attempts + 1, next_at = now()
      FROM (SELECT campaign_id, user_id FROM campaign_recipients WHERE status='pending' AND next_at <= now()
            AND campaign_id IN (SELECT id FROM campaigns WHERE status='sending') ORDER BY campaign_id, user_id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED) x
      WHERE r.campaign_id = x.campaign_id AND r.user_id = x.user_id RETURNING r.campaign_id, r.user_id, r.attempts`);
    if (!claimed.length) break;
    const cache = {};
    // give claimed-but-unsent recipients back untouched (out of time, or Telegram asked us to slow down)
    const release = async rest => {
      for (const y of rest) await db.query(`UPDATE campaign_recipients SET status='pending', attempts = attempts - 1 WHERE campaign_id=$1 AND user_id=$2 AND status='sending'`, [y.campaign_id, y.user_id]);
    };
    for (let i = 0; i < claimed.length; i++) {
      const x = claimed[i], cid = Number(x.campaign_id), uid = Number(x.user_id);
      if (Date.now() >= end) { await release(claimed.slice(i)); break outer; }
      cache[cid] ??= (await db.query('SELECT * FROM campaigns WHERE id=$1', [cid])).rows[0];
      const c = cache[cid];
      if (c.status !== 'sending') { await db.query(`UPDATE campaign_recipients SET status='cancelled' WHERE campaign_id=$1 AND user_id=$2`, [cid, uid]); continue; }
      const [method, body] = payload(c, uid, origin, uid);
      const r = await tgSend(method, body);
      const set = (status, error = null, nextSecs = 0) => db.query(`UPDATE campaign_recipients SET status=$3, error=$4, sent_at = CASE WHEN $3='sent' THEN now() END,
        next_at = now() + make_interval(secs => $5) WHERE campaign_id=$1 AND user_id=$2`, [cid, uid, status, error, nextSecs]);
      if (r.ok) { await set('sent'); sent++; await track(db.query, uid, 'campaign_received', { meta: { campaign: cid } }).catch(() => {}); }
      else if (r.code === 429) { // Telegram says slow down: put it back and stop this tick
        await set('pending', 'Rate limited by Telegram', Number(r.retryAfter) || 5);
        await db.query(`UPDATE campaign_recipients SET attempts = attempts - 1 WHERE campaign_id=$1 AND user_id=$2`, [cid, uid]);
        await release(claimed.slice(i + 1));
        break outer;
      } else if (r.code === 403 || BLOCKED.test(r.desc ?? '')) {
        await set('blocked', r.desc);
        await db.query('UPDATE users SET bot_blocked_at=now() WHERE id=$1', [uid]);
      } else if (r.unknown) await set('failed', `Unknown: ${r.desc} (not retried, it may have been delivered)`);
      else if (r.code >= 500 && Number(x.attempts) < MAX_ATTEMPTS) await set('pending', r.desc, 30 * Number(x.attempts));
      else await set('failed', r.desc);
      await new Promise(res => setTimeout(res, RATE_MS));
    }
  }
  await db.query(`UPDATE campaigns c SET status='done', finished_at=now() WHERE status='sending'
    AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('pending','sending'))`);
  return { sent };
}
const timezone = async q => (await q(`SELECT value FROM settings WHERE key='timezone'`)).rows[0]?.value ?? 'America/New_York';

// ---------- reporting ----------
export async function stats(q, id) {
  const { rows: [c] } = await q('SELECT * FROM campaigns WHERE id=$1', [id]);
  if (!c) throw new HttpError(404, 'Campaign not found');
  const { rows: [s] } = await q(`SELECT count(*) AS total, count(*) FILTER (WHERE status='sent') AS sent, count(*) FILTER (WHERE status='failed') AS failed,
      count(*) FILTER (WHERE status='blocked') AS blocked, count(*) FILTER (WHERE status IN ('pending','sending')) AS pending,
      count(*) FILTER (WHERE status='cancelled') AS cancelled FROM campaign_recipients WHERE campaign_id=$1`, [id]);
  const { rows: clicks } = await q(`SELECT button, count(*) AS c FROM campaign_clicks WHERE campaign_id=$1 GROUP BY button`, [id]);
  const { rows: [u] } = await q(`SELECT count(DISTINCT user_id) AS c FROM campaign_clicks WHERE campaign_id=$1`, [id]);
  const { rows: errors } = await q(`SELECT error, count(*) AS c FROM campaign_recipients WHERE campaign_id=$1 AND status IN ('failed','blocked') AND error IS NOT NULL
    GROUP BY error ORDER BY c DESC LIMIT 6`, [id]);
  const n = k => Number(s[k]);
  return {
    ...row(c), counts: { total: n('total'), sent: n('sent'), failed: n('failed'), blocked: n('blocked'), pending: n('pending'), cancelled: n('cancelled') },
    clickers: Number(u.c), clicks: (c.buttons ?? []).map((b, i) => ({ text: b.text, tracked: !b.app, clicks: Number(clicks.find(x => Number(x.button) === i)?.c ?? 0) })),
    errors: errors.map(e => ({ error: e.error, count: Number(e.c) })),
  };
}
export async function list(q) {
  const { rows } = await q('SELECT id FROM campaigns ORDER BY id DESC LIMIT 50');
  return Promise.all(rows.map(r => stats(q, Number(r.id))));
}
export async function previewCount(q, audience, tz) {
  return { users: (await audienceIds(q, parseAudience(audience), tz, { forMessages: true })).length };
}
export { payload };
