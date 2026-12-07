// Single Netlify Server entry. Express listens on PORT; the app is not exported
// (exporting it would make WebSocket upgrades answer 501).
import { createRequire } from 'node:module';
import { onShutdown } from '@netlify/server';

// Free plan: size small, one instance. fra is EU (Frankfurt).
export const config = {
  region: 'fra',
  size: 'small',
};

if (!process.env.TZ) process.env.TZ = 'Europe/Paris';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const path = require('node:path');
const envFile = path.join(import.meta.dirname, '..', '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const { createApp } = require('../../server/app.js');
// Pool is created once, here, before the process accepts traffic.
const { app, db } = await createApp();
try {
  onShutdown(async () => { await db.pool.end(); });
} catch { /* local node, outside Netlify Server */ }
app.listen(process.env.PORT);
