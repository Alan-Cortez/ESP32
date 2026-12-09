const el = (id) => document.getElementById(id);

let lastLowAlertNotified = false;
let configLoadedOnce = false;
let deferredInstallPrompt = null;

// Registrar Service Worker para PWA instalable en celular
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  el('installAppBtn').classList.remove('hidden');
});

el('installAppBtn').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  el('installAppBtn').classList.add('hidden');
});

function formatDateTime(isoText) {
  if (!isoText) return '—';
  const normalized = isoText.replace(' ', 'T');
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return isoText;
  return d.toLocaleString('es-MX', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function setConnectionState(online) {
  const pill = el('connectionPill');
  const text = el('connectionText');
  pill.classList.toggle('offline', !online);
  text.textContent = online ? 'Conectado' : 'Sin conexión';
}

async function showLocalNotification(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg && reg.showNotification) {
      await reg.showNotification(title, {
        body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: 'protecta-low-gel',
        renotify: true,
      });
      return;
    }
  }
  new Notification(title, { body, icon: '/icons/icon-192.png' });
}

function maybeNotifyBrowser(status) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (status.lowGel && !lastLowAlertNotified) {
    lastLowAlertNotified = true;
    const title = status.emptyGel ? '🚨 PROTECTA: Depósito vacío' : '⚠️ PROTECTA: Gel por acabarse';
    const msg = status.emptyGel
      ? 'El depósito de gel está vacío (0 ml). Recárgalo pronto.'
      : `Quedan ${status.currentMl} ml (${status.percentage}%). Es momento de recargar el gel.`;
    showLocalNotification(title, msg);
  } else if (!status.lowGel) {
    lastLowAlertNotified = false;
  }
}

function renderStatus(status) {
  el('tankFill').style.height = `${status.percentage}%`;
  el('tankFill').classList.toggle('low', status.lowGel && !status.emptyGel);
  el('tankFill').classList.toggle('empty', status.emptyGel);
  el('tankPercent').textContent = `${status.percentage}%`;

  el('currentMlValue').textContent = `${status.currentMl} ml`;
  el('capacityMlValue').textContent = status.capacityMl;
  el('remainingDosesValue').textContent = status.remainingDoses;
  el('doseMlValue').textContent = status.doseMl;

  el('todayDispensesValue').textContent = status.todayDispenses;
  el('todayMlValue').textContent = status.todayMlDispensed;
  el('totalDispensesValue').textContent = status.totalDispenses;
  el('totalMlValue').textContent = `${status.totalMlDispensed} ml`;

  const badge = el('tankBadge');
  const banner = el('alertBanner');
  if (status.emptyGel) {
    badge.textContent = 'Vacío';
    badge.className = 'badge danger';
    banner.className = 'alert-banner';
    el('alertIcon').textContent = '🚨';
    el('alertTitle').textContent = '¡Depósito de gel vacío!';
    el('alertMessage').textContent = 'El nivel llegó a 0 ml. Recarga el depósito de 500 ml para seguir promoviendo la higiene.';
  } else if (status.lowGel) {
    badge.textContent = 'Nivel bajo';
    badge.className = 'badge warn';
    banner.className = 'alert-banner warning';
    el('alertIcon').textContent = '⚠️';
    el('alertTitle').textContent = '¡Gel antibacterial por acabarse!';
    el('alertMessage').textContent = `Quedan ${status.currentMl} ml (${status.percentage}%, aprox. ${status.remainingDoses} usos).`;
  } else {
    badge.textContent = 'Óptimo';
    badge.className = 'badge';
    banner.className = 'alert-banner hidden';
  }

  if (status.lastEvent) {
    const tipo = status.lastEvent.type === 'refill' ? 'Recarga' : 'Dispensado';
    el('lastEventValue').textContent = `${tipo} · ${formatDateTime(status.lastEvent.created_at)}`;
    el('lastEventSub').textContent = status.lastEvent.distance_cm !== null
      ? `Distancia detectada: ${Number(status.lastEvent.distance_cm).toFixed(1)} cm (${status.lastEvent.device_id})`
      : `Origen: ${status.lastEvent.device_id}`;
  } else {
    el('lastEventValue').textContent = 'Sin registros';
    el('lastEventSub').textContent = 'Esperando señal del ESP32';
  }

  if (status.databaseMode) {
    el('dbModeBadge').textContent = `BD: ${status.databaseMode}`;
  }

  const urlList = el('localUrlsList');
  urlList.innerHTML = '';
  const urls = new Set([`${window.location.origin}/api/dispense`]);
  if (status.localIps && status.localIps.length > 0) {
    for (const ip of status.localIps) {
      urls.add(`http://${ip}:${status.port}/api/dispense`);
    }
  }
  for (const url of urls) {
    const li = document.createElement('li');
    li.textContent = url;
    urlList.appendChild(li);
  }

  if (!configLoadedOnce) {
    el('cfgCapacity').value = status.capacityMl;
    el('cfgDose').value = status.doseMl;
    el('cfgThreshold').value = status.lowThresholdMl;
    configLoadedOnce = true;
  }

  maybeNotifyBrowser(status);
}

function renderHistory(events) {
  const tbody = el('historyTableBody');
  if (!events || events.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Aún no hay activaciones registradas.</td></tr>';
    return;
  }

  tbody.innerHTML = events
    .map((ev) => {
      const isRefill = ev.type === 'refill';
      const tagClass = isRefill ? 'tag tag-refill' : 'tag tag-dispense';
      const tagLabel = isRefill ? 'Recarga' : 'Gel dispensado';
      const distText = ev.distance_cm !== null ? `${Number(ev.distance_cm).toFixed(1)} cm` : '—';
      const amountPrefix = isRefill ? '+' : '-';
      return `
        <tr>
          <td>${ev.id}</td>
          <td>${formatDateTime(ev.created_at)}</td>
          <td><span class="${tagClass}">${tagLabel}</span></td>
          <td>${ev.device_id}</td>
          <td>${distText}</td>
          <td>${amountPrefix}${Number(ev.amount_ml).toFixed(1)} ml</td>
          <td><strong>${Number(ev.remaining_ml).toFixed(1)} ml</strong></td>
        </tr>
      `;
    })
    .join('');
}

function renderDailyChart(dailyLast7) {
  const container = el('dailyChart');
  if (!dailyLast7 || dailyLast7.length === 0) {
    container.innerHTML = '<p class="empty-state">Aún no hay datos suficientes para mostrar la gráfica.</p>';
    return;
  }

  const maxCount = Math.max(...dailyLast7.map((d) => d.count), 1);
  container.innerHTML = dailyLast7
    .map((item) => {
      const pct = Math.max(6, Math.round((item.count / maxCount) * 100));
      const shortDay = item.day.slice(5);
      return `
        <div class="chart-bar-col">
          <span class="chart-count">${item.count}</span>
          <div class="chart-bar-track">
            <div class="chart-bar-fill" style="height: ${pct}%"></div>
          </div>
          <span class="chart-day">${shortDay}</span>
        </div>
      `;
    })
    .join('');
}

async function refreshAll() {
  try {
    const [statusRes, historyRes, statsRes] = await Promise.all([
      fetch('/api/status'),
      fetch('/api/history?limit=40'),
      fetch('/api/stats'),
    ]);
    if (!statusRes.ok) throw new Error('Error de estado');

    const status = await statusRes.json();
    const history = await historyRes.json();
    const stats = await statsRes.json();

    renderStatus(status);
    renderHistory(history.events);
    renderDailyChart(stats.dailyLast7);
    setConnectionState(true);
  } catch {
    setConnectionState(false);
  }
}

async function triggerSimulate() {
  const randomDistance = Number((5 + Math.random() * 3).toFixed(1));
  await fetch('/api/dispense', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ distancia: randomDistance, deviceId: 'prueba-web' }),
  });
  await refreshAll();
}

async function triggerRefill() {
  await fetch('/api/refill', { method: 'POST' });
  await refreshAll();
}

el('simulateBtn').addEventListener('click', triggerSimulate);
el('refillBtn').addEventListener('click', triggerRefill);
el('bannerRefillBtn').addEventListener('click', triggerRefill);

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

el('notifyPermBtn').addEventListener('click', async () => {
  if (!('Notification' in window)) {
    alert('Este navegador no soporta notificaciones.');
    return;
  }
  const btn = el('notifyPermBtn');
  btn.disabled = true;
  btn.textContent = 'Activando...';

  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      btn.textContent = 'Permiso denegado';
      return;
    }

    if ('serviceWorker' in navigator && 'PushManager' in window) {
      const reg = await navigator.serviceWorker.ready;
      const keyRes = await fetch('/api/push-key');
      const { publicKey } = await keyRes.json();

      if (publicKey) {
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey),
          });
        }
        await fetch('/api/push-subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sub),
        });
        await fetch('/api/push-test', { method: 'POST' });
        btn.textContent = 'Avisos push activos ✓';
        return;
      }
    }

    await showLocalNotification('🔔 PROTECTA: Avisos activos', 'Recibirás alertas cuando el gel esté por acabarse.');
    btn.textContent = 'Avisos activos ✓';
  } catch (err) {
    console.error(err);
    btn.textContent = 'Reintentar avisos';
  } finally {
    btn.disabled = false;
  }
});

el('configForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    capacityMl: Number(el('cfgCapacity').value),
    doseMl: Number(el('cfgDose').value),
    lowThresholdMl: Number(el('cfgThreshold').value),
  };

  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (res.ok) {
    el('saveFeedback').textContent = 'Configuración guardada ✓';
    setTimeout(() => {
      el('saveFeedback').textContent = '';
    }, 3000);
    await refreshAll();
  }
});

refreshAll();
setInterval(refreshAll, 3000);
