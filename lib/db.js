const fs = require('node:fs');
const path = require('node:path');
const { createClient } = require('@libsql/client');

let client = null;
let schemaPromise = null;

function getClient() {
  if (client) return client;

  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;

  if (url && url.trim()) {
    client = createClient({
      url: url.trim(),
      authToken: authToken ? authToken.trim() : undefined,
    });
  } else {
    const dataDir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const dbFile = path.join(dataDir, 'dispenser.db').replace(/\\/g, '/');
    client = createClient({
      url: `file:${dbFile}`,
    });
  }

  return client;
}

async function ensureSchema() {
  if (!schemaPromise) {
    const db = getClient();
    schemaPromise = (async () => {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS config (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          capacity_ml REAL NOT NULL DEFAULT 500,
          current_ml REAL NOT NULL DEFAULT 500,
          dose_ml REAL NOT NULL DEFAULT 2,
          low_threshold_ml REAL NOT NULL DEFAULT 75,
          low_alert_sent INTEGER NOT NULL DEFAULT 0,
          discord_webhook_url TEXT NOT NULL DEFAULT ''
        )
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL CHECK (type IN ('dispense', 'refill')),
          device_id TEXT NOT NULL DEFAULT 'esp32-principal',
          distance_cm REAL,
          amount_ml REAL NOT NULL,
          remaining_ml REAL NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        )
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint TEXT PRIMARY KEY,
          subscription_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        )
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS vapid_keys (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          public_key TEXT NOT NULL,
          private_key TEXT NOT NULL
        )
      `);

      await db.execute(`
        INSERT OR IGNORE INTO config (id, capacity_ml, current_ml, dose_ml, low_threshold_ml, low_alert_sent, discord_webhook_url)
        VALUES (1, 500, 500, 2, 75, 0, '')
      `);

      const existingKeys = await db.execute('SELECT public_key, private_key FROM vapid_keys WHERE id = 1');
      if (existingKeys.rows.length === 0) {
        const webpush = require('web-push');
        const keys = webpush.generateVAPIDKeys();
        await db.execute({
          sql: 'INSERT OR IGNORE INTO vapid_keys (id, public_key, private_key) VALUES (1, ?, ?)',
          args: [keys.publicKey, keys.privateKey],
        });
      }
    })();
  }
  return schemaPromise;
}

module.exports = { getClient, ensureSchema };
