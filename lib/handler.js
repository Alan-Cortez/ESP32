const os = require('node:os');
const { getClient, ensureSchema } = require('./db');

function getLocalIPv4Addresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push(net.address);
      }
    }
  }
  return addresses;
}

async function getConfig() {
  const db = getClient();
  const res = await db.execute('SELECT * FROM config WHERE id = 1');
  return res.rows[0];
}

async function getStatusPayload() {
  const db = getClient();
  const cfg = await getConfig();

  const totalsRes = await db.execute(
    `SELECT
      COUNT(*) AS total_dispenses,
      COALESCE(SUM(amount_ml), 0) AS total_ml_dispensed
    FROM events
    WHERE type = 'dispense'`
  );
  const totals = totalsRes.rows[0];

  const todayRes = await db.execute(
    `SELECT
      COUNT(*) AS today_dispenses,
      COALESCE(SUM(amount_ml), 0) AS today_ml_dispensed
    FROM events
    WHERE type = 'dispense'
      AND date(created_at, '-6 hours') = date('now', '-6 hours')`
  );
  const today = todayRes.rows[0];

  const lastRes = await db.execute(
    `SELECT id, type, device_id, distance_cm, amount_ml, remaining_ml, created_at
    FROM events
    ORDER BY id DESC
    LIMIT 1`
  );
  const lastEvent = lastRes.rows[0] || null;

  const capacityMl = Number(cfg.capacity_ml);
  const currentMl = Number(cfg.current_ml);
  const doseMl = Number(cfg.dose_ml);
  const lowThresholdMl = Number(cfg.low_threshold_ml);

  const percentage = capacityMl > 0
    ? Math.max(0, Math.min(100, Math.round((currentMl / capacityMl) * 100)))
    : 0;

  const remainingDoses = doseMl > 0 ? Math.floor(currentMl / doseMl) : 0;
  const lowGel = currentMl <= lowThresholdMl;
  const emptyGel = currentMl <= 0;

  return {
    capacityMl,
    currentMl: Number(currentMl.toFixed(1)),
    doseMl,
    lowThresholdMl,
    percentage,
    remainingDoses,
    lowGel,
    emptyGel,
    totalDispenses: Number(totals.total_dispenses),
    totalMlDispensed: Number(Number(totals.total_ml_dispensed).toFixed(1)),
    todayDispenses: Number(today.today_dispenses),
    todayMlDispensed: Number(Number(today.today_ml_dispensed).toFixed(1)),
    lastEvent,
    localIps: process.env.VERCEL ? [] : getLocalIPv4Addresses(),
    port: Number(process.env.PORT) || 3000,
    databaseMode: process.env.TURSO_DATABASE_URL ? 'Turso' : 'SQLite local',
  };
}

async function sendPushNotifications(title, bodyText) {
  let webpush;
  try {
    webpush = require('web-push');
  } catch (err) {
    console.error('web-push no disponible:', err.message);
    return;
  }
  const db = getClient();
  const keysRes = await db.execute('SELECT public_key, private_key FROM vapid_keys WHERE id = 1');
  if (keysRes.rows.length === 0) return;

  const { public_key: publicKey, private_key: privateKey } = keysRes.rows[0];
  webpush.setVapidDetails('mailto:contacto@protecta.local', String(publicKey), String(privateKey));

  const subsRes = await db.execute('SELECT endpoint, subscription_json FROM push_subscriptions');
  const payload = JSON.stringify({ title, body: bodyText, url: '/' });

  await Promise.all(
    subsRes.rows.map(async (row) => {
      try {
        const subscription = JSON.parse(String(row.subscription_json));
        await webpush.sendNotification(subscription, payload);
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await db.execute({
            sql: 'DELETE FROM push_subscriptions WHERE endpoint = ?',
            args: [row.endpoint],
          });
        }
      }
    })
  );
}

function sendJson(res, statusCode, data) {
  const json = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(json);
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === 'string') {
    try {
      return Promise.resolve(req.body.trim() ? JSON.parse(req.body) : {});
    } catch {
      return Promise.reject(new Error('JSON inválido'));
    }
  }

  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('Cuerpo demasiado grande'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

async function handleApiRequest(req, res, forcedPathname) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = forcedPathname || parsedUrl.pathname;

  try {
    await ensureSchema();
    const db = getClient();

    if (req.method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, await getStatusPayload());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/history') {
      const limitParam = Number(parsedUrl.searchParams.get('limit')) || 50;
      const limit = Math.max(1, Math.min(200, limitParam));
      const result = await db.execute({
        sql: `SELECT id, type, device_id, distance_cm, amount_ml, remaining_ml, created_at
              FROM events
              ORDER BY id DESC
              LIMIT ?`,
        args: [limit],
      });
      sendJson(res, 200, { events: result.rows });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/stats') {
      const dailyRes = await db.execute(
        `SELECT date(created_at, '-6 hours') AS day, COUNT(*) AS count, COALESCE(SUM(amount_ml), 0) AS total_ml
         FROM events
         WHERE type = 'dispense'
           AND date(created_at, '-6 hours') >= date('now', '-6 hours', '-6 days')
         GROUP BY day
         ORDER BY day ASC`
      );
      sendJson(res, 200, { dailyLast7: dailyRes.rows });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/dispense') {
      const body = await readJsonBody(req);
      const cfg = await getConfig();
      const distance = body.distancia !== undefined
        ? Number(body.distancia)
        : (body.distance !== undefined ? Number(body.distance) : null);
      const amountMl = body.ml !== undefined && Number(body.ml) > 0
        ? Number(body.ml)
        : Number(cfg.dose_ml);
      const deviceId = typeof body.deviceId === 'string' && body.deviceId.trim()
        ? body.deviceId.trim()
        : 'esp32-principal';

      const newCurrentMl = Math.max(0, Number((Number(cfg.current_ml) - amountMl).toFixed(2)));
      const lowThresholdMl = Number(cfg.low_threshold_ml);
      const capacityMl = Number(cfg.capacity_ml);
      const isLow = newCurrentMl <= lowThresholdMl;
      const isEmpty = newCurrentMl <= 0;

      await db.execute({
        sql: 'UPDATE config SET current_ml = ? WHERE id = 1',
        args: [newCurrentMl],
      });

      const insertResult = await db.execute({
        sql: `INSERT INTO events (type, device_id, distance_cm, amount_ml, remaining_ml)
              VALUES ('dispense', ?, ?, ?, ?)`,
        args: [deviceId, Number.isFinite(distance) ? distance : null, amountMl, newCurrentMl],
      });

      if (isLow && !Number(cfg.low_alert_sent)) {
        await db.execute('UPDATE config SET low_alert_sent = 1 WHERE id = 1');
        const pct = capacityMl > 0 ? Math.round((newCurrentMl / capacityMl) * 100) : 0;
        const title = isEmpty
          ? '🚨 PROTECTA: Depósito de gel vacío'
          : '⚠️ PROTECTA: Gel por acabarse';
        const bodyText = isEmpty
          ? 'El depósito llegó a 0 ml. Recárgalo pronto.'
          : `Quedan ${newCurrentMl.toFixed(1)} ml (${pct}%). Es momento de recargar el gel.`;
        await sendPushNotifications(title, bodyText);
      }

      const status = await getStatusPayload();
      sendJson(res, 201, {
        ok: true,
        eventId: Number(insertResult.lastInsertRowid),
        lowGel: status.lowGel,
        emptyGel: status.emptyGel,
        status,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/refill') {
      const cfg = await getConfig();
      const newCurrentMl = Number(cfg.capacity_ml);

      await db.execute({
        sql: 'UPDATE config SET current_ml = ?, low_alert_sent = 0 WHERE id = 1',
        args: [newCurrentMl],
      });
      await db.execute({
        sql: `INSERT INTO events (type, device_id, distance_cm, amount_ml, remaining_ml)
              VALUES ('refill', 'panel-web', NULL, ?, ?)`,
        args: [newCurrentMl, newCurrentMl],
      });

      sendJson(res, 200, { ok: true, status: await getStatusPayload() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/config') {
      const body = await readJsonBody(req);
      const cfg = await getConfig();

      const capacityMl = body.capacityMl !== undefined && Number(body.capacityMl) > 0
        ? Number(body.capacityMl)
        : Number(cfg.capacity_ml);
      const doseMl = body.doseMl !== undefined && Number(body.doseMl) > 0
        ? Number(body.doseMl)
        : Number(cfg.dose_ml);
      const lowThresholdMl = body.lowThresholdMl !== undefined && Number(body.lowThresholdMl) >= 0
        ? Number(body.lowThresholdMl)
        : Number(cfg.low_threshold_ml);

      const clampedCurrent = Math.min(Number(cfg.current_ml), capacityMl);
      const resetAlert = clampedCurrent > lowThresholdMl ? 0 : Number(cfg.low_alert_sent);

      await db.execute({
        sql: `UPDATE config
              SET capacity_ml = ?, current_ml = ?, dose_ml = ?, low_threshold_ml = ?, low_alert_sent = ?
              WHERE id = 1`,
        args: [capacityMl, clampedCurrent, doseMl, lowThresholdMl, resetAlert],
      });

      sendJson(res, 200, { ok: true, status: await getStatusPayload() });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/push-key') {
      const keysRes = await db.execute('SELECT public_key FROM vapid_keys WHERE id = 1');
      sendJson(res, 200, { publicKey: keysRes.rows[0]?.public_key || '' });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/push-subscribe') {
      const subscription = await readJsonBody(req);
      if (!subscription || !subscription.endpoint) {
        sendJson(res, 400, { error: 'Suscripción inválida' });
        return;
      }
      await db.execute({
        sql: `INSERT OR REPLACE INTO push_subscriptions (endpoint, subscription_json)
              VALUES (?, ?)`,
        args: [subscription.endpoint, JSON.stringify(subscription)],
      });
      sendJson(res, 201, { ok: true });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/push-test') {
      await sendPushNotifications(
        '🔔 PROTECTA: Avisos activados',
        'Recibirás una alerta aquí cuando el gel esté por acabarse.'
      );
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: 'Ruta de API no encontrada' });
  } catch (err) {
    console.error('Error en API:', err);
    sendJson(res, 500, { error: err.message || 'Error en el servidor' });
  }
}

module.exports = { handleApiRequest, getLocalIPv4Addresses };
