// Append-only admin audit log (the database refuses updates and deletes, see lib/db.js v9).
// Never pass tokens, cookies or other secrets in before/after.
export async function audit(q, { admin = null, action, targetType = null, targetId = null, status = 'ok', reason = null, before = null, after = null, rid = null }) {
  await q(`INSERT INTO admin_audit (admin_id, action, target_type, target_id, status, reason, before, after, correlation_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [admin, action, targetType, targetId == null ? null : String(targetId), status, reason, before && JSON.stringify(before), after && JSON.stringify(after), rid]);
}

export async function listAudit(q, { admin, action, target, from, to, page = 1, size = 50 } = {}) {
  const p = [], w = ['true'];
  const add = v => { p.push(v); return `$${p.length}`; };
  if (admin && /^\d{1,15}$/.test(admin)) w.push(`admin_id = ${add(Number(admin))}`);
  if (action && /^[\w.]{1,40}$/.test(action)) w.push(`action = ${add(action)}`);
  if (target && /^[\w-]{1,40}$/.test(target)) w.push(`target_id = ${add(target)}`);
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) w.push(`created_at >= ${add(from)}::date`);
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) w.push(`created_at < ${add(to)}::date + 1`);
  const pg = Math.max(1, Number(page) || 1), ps = Math.max(10, Math.min(200, Number(size) || 50));
  const { rows: [{ total }] } = await q(`SELECT count(*) AS total FROM admin_audit WHERE ${w.join(' AND ')}`, p);
  const { rows } = await q(`SELECT a.*, ad.name AS admin_name FROM admin_audit a LEFT JOIN admins ad ON ad.telegram_id = a.admin_id
    WHERE ${w.join(' AND ').replace(/\b(admin_id|action|target_id|created_at)\b/g, 'a.$1')} ORDER BY a.id DESC LIMIT ${ps} OFFSET ${(pg - 1) * ps}`, p);
  const { rows: actions } = await q('SELECT DISTINCT action FROM admin_audit ORDER BY 1');
  return {
    total: Number(total), page: pg, size: ps, actions: actions.map(r => r.action),
    items: rows.map(r => ({ id: Number(r.id), admin: r.admin_id == null ? null : Number(r.admin_id), adminName: r.admin_name, action: r.action,
      targetType: r.target_type, targetId: r.target_id, status: r.status, reason: r.reason, before: r.before, after: r.after, rid: r.correlation_id, at: r.created_at })),
  };
}
