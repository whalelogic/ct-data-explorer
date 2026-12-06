/** Data access for saved reports. A report stores the selection, never a rendered image. */
import { pool } from '../db/pool.js';

const SELECT = `
  SELECT r.id, r.title, r.slug,
         CASE WHEN d.row_label_key IS NOT NULL AND NOT JSON_CONTAINS_PATH(r.selection, 'one', '$.compareBy', '$.comparison')
              THEN JSON_SET(r.selection, '$.compareBy', d.row_label_key)
              ELSE r.selection END AS selection,
         r.created_by, r.dataset_id, r.created_at, r.updated_at, r.is_private,
         CONCAT(u.first_name, ' ', u.last_name) AS creator_name,
         d.name AS dataset_name, d.vintage AS dataset_vintage, d.version AS dataset_version, d.presentation AS dataset_presentation
  FROM reports r
  JOIN users u ON u.id = r.created_by
  JOIN datasets d ON d.id = r.dataset_id`;

const VISIBLE = '((NOT r.is_private AND NOT d.is_private) OR r.created_by = ?)';

/**
 * Newest first; optional case-insensitive search on report title and dataset name.
 * The _as_ci collation matches regardless of case but not accents, like PostgreSQL's ILIKE.
 */
export async function list(query, user, db = pool) {
  const pattern = query ? `%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
  const { rows } = await db.query(
    `${SELECT}
     WHERE ${VISIBLE} AND (? IS NULL
        OR r.title COLLATE utf8mb4_0900_as_ci LIKE ?
        OR d.name COLLATE utf8mb4_0900_as_ci LIKE ?
        OR JSON_UNQUOTE(JSON_EXTRACT(d.presentation, '$.displayName')) COLLATE utf8mb4_0900_as_ci LIKE ?)
     ORDER BY r.updated_at DESC
     LIMIT 200`,
    [user?.id ?? null, pattern, pattern, pattern, pattern],
  );
  return rows;
}

export async function findById(id, user, db = pool) {
  const { rows } = await db.query(`${SELECT} WHERE r.id = ? AND ${VISIBLE}`, [id, user?.id ?? null]);
  return rows[0] ?? null;
}

export async function findBySlug(slug, user, db = pool) {
  const { rows } = await db.query(`${SELECT} WHERE r.slug = ? AND ${VISIBLE}`, [slug, user?.id ?? null]);
  return rows[0] ?? null;
}

export async function slugTaken(slug, excludeId = null, db = pool) {
  const { rows } = await db.query(
    'SELECT 1 FROM reports WHERE slug = ? AND (? IS NULL OR id <> ?) LIMIT 1',
    [slug, excludeId, excludeId],
  );
  return rows.length > 0;
}

export async function referencesDataset(datasetId, db) {
  const { rows } = await db.query(
    `SELECT 1 FROM reports WHERE dataset_id = ?
     OR JSON_CONTAINS(selection, JSON_OBJECT('datasetId', ?), '$.comparison.sources') LIMIT 1`,
    [datasetId, datasetId],
  );
  return rows.length > 0;
}

export async function insert({ title, slug, selection, createdBy, datasetId, isPrivate = false }, db = pool) {
  const { insertId } = await db.query(
    'INSERT INTO reports (title, slug, selection, created_by, dataset_id, is_private) VALUES (?, ?, ?, ?, ?, ?)',
    [title, slug, JSON.stringify(selection), createdBy, datasetId, isPrivate],
  );
  return insertId;
}

export async function update(id, { title, slug, selection, datasetId, isPrivate = false }, db = pool) {
  await db.query(
    `UPDATE reports
     SET title = ?, slug = IF(is_private AND NOT ?, slug, ?), selection = ?, dataset_id = ?,
         is_private = is_private OR ?, updated_at = NOW(3)
     WHERE id = ?`,
    [title, isPrivate, slug, JSON.stringify(selection), datasetId, isPrivate, id],
  );
}

/** Keep the existing comparison basis on reports saved before that choice was stored. */
export async function pinRecordCompareColumn(datasetId, fieldKey, db = pool) {
  if (!fieldKey) return;
  await db.query(
    `UPDATE reports SET selection = JSON_SET(selection, '$.compareBy', ?)
     WHERE dataset_id = ? AND NOT JSON_CONTAINS_PATH(selection, 'one', '$.compareBy', '$.comparison')`,
    [fieldKey, datasetId],
  );
}

export async function remove(id, db = pool) {
  await db.query('DELETE FROM reports WHERE id = ?', [id]);
}
