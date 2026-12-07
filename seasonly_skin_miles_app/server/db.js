'use strict';
// Postgres through Netlify Database. Queries use db.sql (outside a transaction)
// and a single pool client for BEGIN/COMMIT/ROLLBACK.
const { AsyncLocalStorage } = require('node:async_hooks');
const { getDatabase } = require('@netlify/database');
const { types } = require('pg');

// COUNT(*) and other BIGINT values are numbers in this app, as they were in SQLite.
types.setTypeParser(20, (value) => (value === null ? null : Number(value)));

const als = new AsyncLocalStorage();
const pools = new Map();
// Tables whose INSERT should return the generated id (SQLite lastInsertRowid).
const SERIAL = new Set(['users', 'push_subs', 'outbox', 'messages', 'contests', 'gifts', 'collabs']);

function toPg(sql) {
  const ignore = /insert\s+or\s+ignore\s+into/i.test(sql);
  const src = sql.replace(/insert\s+or\s+ignore\s+into/gi, 'INSERT INTO');
  let out = '';
  let i = 0;
  let n = 0;
  while (i < src.length) {
    if (src[i] === "'") {
      const start = i;
      i += 1;
      while (i < src.length) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") { i += 2; continue; }
          i += 1;
          break;
        }
        i += 1;
      }
      out += src.slice(start, i);
      continue;
    }
    if (src[i] === '?') { n += 1; out += `$${n}`; i += 1; continue; }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (word && word[0].toUpperCase() === 'LIKE') { out += 'ILIKE'; i += word[0].length; continue; }
    out += src[i];
    i += 1;
  }
  if (ignore && !/\bon\s+conflict\b/i.test(out)) out += ' ON CONFLICT DO NOTHING';
  return out;
}

function withReturning(sql) {
  const m = /^\s*insert\s+into\s+([a-z_]+)/i.exec(sql);
  if (!m || !SERIAL.has(m[1].toLowerCase())) return sql;
  if (/\breturning\b/i.test(sql)) return sql;
  return `${sql} RETURNING id`;
}

function openDb(opts = {}) {
  const key = opts.connectionString || process.env.NETLIFY_DB_URL || 'default';
  if (pools.has(key)) return pools.get(key);
  const database = getDatabase(opts.connectionString ? { connectionString: opts.connectionString } : undefined);
  // Outbound connections are closed after 60s idle. Release ours first.
  if (database.pool && database.pool.options) database.pool.options.idleTimeoutMillis = 20_000;

  async function exec(text, params) {
    const pgSql = withReturning(toPg(text));
    const client = als.getStore();
    if (client) {
      const res = await client.query(pgSql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    }
    const rows = await database.sql.unsafe(pgSql, params);
    const list = Array.isArray(rows) ? rows : [];
    return { rows: list, rowCount: list.length };
  }

  function prepare(text) {
    return {
      get: (...params) => exec(text, params).then((r) => r.rows[0]),
      all: (...params) => exec(text, params).then((r) => r.rows),
      run: (...params) => exec(text, params).then((r) => ({
        lastInsertRowid: r.rows[0] && r.rows[0].id,
        changes: r.rowCount,
        rows: r.rows,
      })),
    };
  }

  async function tx(fn) {
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await als.run(client, () => fn());
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* connection already failed */ }
      throw err;
    } finally {
      client.release();
    }
  }

  async function getSetting(settingKey, fallback = null) {
    const row = await prepare('SELECT value FROM settings WHERE key = ?').get(settingKey);
    return row ? JSON.parse(row.value) : fallback;
  }
  async function setSetting(settingKey, value) {
    await prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(settingKey, JSON.stringify(value));
  }

  const api = { sql: database.sql, pool: database.pool, prepare, tx, getSetting, setSetting, driver: database.driver };
  pools.set(key, api);
  return api;
}

async function closeAll() {
  const open = [...pools.values()];
  pools.clear();
  for (const db of open) {
    try { await db.pool.end(); } catch { /* already closed */ }
  }
}

module.exports = { openDb, closeAll, toPg };
