'use strict';
// Local Postgres (Netlify Database emulator) and a real @netlify/blobs client
// pointed at an in-process store, so tests do not need a Netlify account.
const path = require('node:path');

const blobs = new Map();

function blobsFetch(url, options = {}) {
  const u = new URL(url, 'http://blobs.test');
  if (!u.hostname.endsWith('blobs.test') && !String(url).includes('blobs.test')) {
    throw new Error('unexpected blob url ' + url);
  }
  if (!String(url).includes('region:eu-central-1') && u.searchParams.get('region') !== 'eu-central-1') {
    return new Response('region', { status: 400 });
  }
  const parts = u.pathname.split('/').filter(Boolean);
  const key = decodeURIComponent(parts[parts.length - 1] || '');
  const method = String(options.method || 'GET').toUpperCase();
  if (method === 'PUT') {
    const body = options.body;
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    blobs.set(key, buf);
    return new Response(null, { status: 200, headers: { etag: '"1"' } });
  }
  if (method === 'GET') {
    const buf = blobs.get(key);
    if (!buf) return new Response(null, { status: 404 });
    return new Response(buf, { status: 200 });
  }
  if (method === 'HEAD') {
    if (!blobs.has(key)) return new Response(null, { status: 404 });
    return new Response(null, { status: 200, headers: { etag: '"1"' } });
  }
  if (method === 'DELETE') {
    blobs.delete(key);
    return new Response(null, { status: 204 });
  }
  return new Response('no', { status: 400 });
}

let installed = false;
async function installBlobs() {
  if (installed) return;
  installed = true;
  const { setEnvironmentContext } = await import('@netlify/blobs');
  const orig = global.fetch;
  global.fetch = (url, options) => {
    if (String(url).includes('blobs.test')) return Promise.resolve(blobsFetch(url, options));
    return orig(url, options);
  };
  setEnvironmentContext({
    siteID: 'test-site',
    token: 'test-token',
    edgeURL: 'http://blobs.test/',
    uncachedEdgeURL: 'http://blobs.test/',
  });
}

async function startDb() {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const db = new NetlifyDB({ logger() {} });
  const connectionString = await db.start();
  await db.applyMigrations(path.join(__dirname, '..', 'netlify', 'database', 'migrations'));
  await installBlobs();
  return {
    connectionString,
    async stop() { await db.stop(); },
  };
}

module.exports = { startDb, installBlobs };
