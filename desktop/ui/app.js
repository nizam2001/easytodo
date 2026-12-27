// EasyFIE To-Do Ultra-Lightweight Desktop Overlay Client (v0.2.0)
// 5-min ETag 304 polling + Instant Optimistic Writes + Offline Queue + HUD Sync

const STORAGE_KEY = 'easytodo_config_v1';
const CACHE_KEY = 'easytodo_cache_v1';
const QUEUE_KEY = 'easytodo_queue_v1';
const HUD_KEY = 'easytodo_hud_v1';
const DEFAULT_API = 'https://easyfie.com/api/v1/todo';
const APP_VERSION = '0.8.0';
const SYNC_INTERVAL_MS = 5 * 60 * 1000;

let config = loadJson(STORAGE_KEY, {
  apiBase: DEFAULT_API,
  token: '',
});

let hud = loadJson(HUD_KEY, {
  opacity: 0.80,
  pin_mode: 'desktop',
  privacy_mode: false,
  position: null,
});

let state = loadJson(CACHE_KEY, {
  etag: '',
  userName: '',
  tasks: [],
  routines: [],
  notifications: [],
  widgets: [],
});

let activeHudTab = 'tasks';
let alertedKeys = {};
let activeAlarm = null;
let snoozedAlarms = [];
let alarmRingTimer = null;

let offlineQueue = loadArray(QUEUE_KEY);
let ctxTaskId = null;

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function loadArray(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveState() { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); }
function saveHud() { localStorage.setItem(HUD_KEY, JSON.stringify(hud)); }
function saveQueue() { localStorage.setItem(QUEUE_KEY, JSON.stringify(offlineQueue)); }

function setBadge(text) {
  document.getElementById('sync-badge').textContent = text;
}

function applyHudUI() {
  const alpha = Math.min(0.95, Math.max(0.35, Number(hud.opacity) || 0.80));
  document.documentElement.style.setProperty('--hud-alpha', String(alpha));
  document.getElementById('input-opacity').value = String(alpha);
  document.getElementById('opacity-val').textContent = `${Math.round(alpha * 100)}%`;

  document.getElementById('select-pin').value = hud.pin_mode === 'top' ? 'top' : 'desktop';
  document.getElementById('btn-pin').classList.toggle('active', hud.pin_mode === 'top');

  const root = document.getElementById('hud');
  root.classList.toggle('privacy-on', !!hud.privacy_mode);
  document.getElementById('btn-privacy').classList.toggle('active', !!hud.privacy_mode);
  const privChk = document.getElementById('toggle-privacy-setting');
  if (privChk) privChk.checked = !!hud.privacy_mode;
  const userEl = document.getElementById('connected-user');
  if (userEl) userEl.textContent = state.userName ? `Signed in: ${state.userName}` : (config.token ? 'Connected' : 'Not connected');

  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) {
    invoke('set_pin_mode', { mode: hud.pin_mode }).catch(() => {});
  }
}

async function persistHudRemote(patch) {
  Object.assign(hud, patch);
  saveHud();
  applyHudUI();
  if (!config.token) return;
  try {
    await apiFetch('/hud-settings', { method: 'PATCH', body: JSON.stringify(patch) });
  } catch {}
}

async function apiFetch(path, options = {}) {
  if (!config.token) throw new Error('Not paired');
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${config.token}`,
    ...(options.headers || {}),
  };
  if (options.body) headers['Content-Type'] = 'application/json';
  return fetch(`${config.apiBase.replace(/\/$/, '')}${path}`, { ...options, headers });
}

function enqueue(op) {
  offlineQueue.push(op);
  saveQueue();
  setBadge(`Queued (${offlineQueue.length})`);
}

async function flushOfflineQueue() {
  if (!offlineQueue.length || !config.token) return;
  const remaining = [];
  for (const op of offlineQueue) {
    try {
      const res = await apiFetch(op.path, {
        method: op.method,
        body: op.body ? JSON.stringify(op.body) : undefined,
      });
      if (!res.ok && res.status >= 500) remaining.push(op);
    } catch {
      remaining.push(op);
    }
  }
  offlineQueue = remaining;
  saveQueue();
  if (!remaining.length) state.etag = '';
}

async function syncNow() {
  if (!config.token) {
    setBadge('Connect');
    document.getElementById('connect-panel').classList.remove('hidden');
    document.getElementById('settings-panel').classList.add('hidden');
    return;
  }
  document.getElementById('connect-panel').classList.add('hidden');
  setBadge('Syncing...');
  await flushOfflineQueue();

  try {
    const headers = state.etag ? { 'If-None-Match': state.etag } : {};
    const res = await apiFetch('/overlay-sync', { method: 'GET', headers });
    if (res.status === 304) {
      setBadge(offlineQueue.length ? `Queued (${offlineQueue.length})` : 'Synced');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.etag = res.headers.get('ETag') || data.etag || '';
    if (data.user?.name) state.userName = data.user.name;
    state.tasks = data.tasks || [];
    state.routines = data.routines || [];
    state.notifications = data.notifications || [];
    state.widgets = data.widgets || [];
    if (data.hud) {
      hud.opacity = data.hud.opacity ?? hud.opacity;
      hud.pin_mode = data.hud.pin_mode ?? hud.pin_mode;
      hud.privacy_mode = !!data.hud.privacy_mode;
      saveHud();
      applyHudUI();
    }
    saveState();
    render();
    setBadge(offlineQueue.length ? `Queued (${offlineQueue.length})` : 'Synced');
  } catch (err) {
    console.error(err);
    setBadge(offlineQueue.length ? `Offline (${offlineQueue.length})` : 'Offline');
  }
}

async function toggleTask(id) {
  const task = state.tasks.find(t => String(t.id) === String(id));
  if (!task) return;
  const next = !task.is_done;
  task.is_done = next;
  saveState();
  render();

  if (String(id).startsWith('local-')) return;
  try {
    const res = await apiFetch(`/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_done: next }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    state.etag = '';
    setBadge('Saved');
  } catch {
    enqueue({ path: `/tasks/${id}`, method: 'PATCH', body: { is_done: next } });
  }
}

async function togglePriority(id) {
  const task = state.tasks.find(t => String(t.id) === String(id));
  if (!task) return;
  const next = task.priority === 1 ? 0 : 1;
  task.priority = next;
  saveState();
  render();

  if (String(id).startsWith('local-')) return;
  try {
    const res = await apiFetch(`/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ priority: next }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    state.etag = '';
  } catch {
    enqueue({ path: `/tasks/${id}`, method: 'PATCH', body: { priority: next } });
  }
}

async function moveToTomorrow(id) {
  const task = state.tasks.find(t => String(t.id) === String(id));
  if (!task) return;
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const due = d.toISOString().slice(0, 10);
  task.due_date = due;
  saveState();
  render();

  if (String(id).startsWith('local-')) return;
  try {
    const res = await apiFetch(`/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ due_date: due }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    state.etag = '';
    setBadge('Moved');
  } catch {
    enqueue({ path: `/tasks/${id}`, method: 'PATCH', body: { due_date: due } });
  }
}

async function deleteTask(id) {
  state.tasks = state.tasks.filter(t => String(t.id) !== String(id));
  saveState();
  render();

  if (String(id).startsWith('local-')) return;
  try {
    const res = await apiFetch(`/tasks/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    state.etag = '';
  } catch {
    enqueue({ path: `/tasks/${id}`, method: 'DELETE' });
  }
}

function parseMagicTask(raw) {
  let text = String(raw || '').trim();
  let due_date = null, reminder_time = null, priority = 0, tag = 'General';
  if (/(?:^|\s)!(high|urgent|1)\b/i.test(text)) {
    priority = 1; text = text.replace(/(?:^|\s)!(high|urgent|1)\b/ig, ' ');
  }
  const tagM = text.match(/(?:^|\s)#([A-Za-z][A-Za-z0-9_-]{1,24})\b/);
  if (tagM) { tag = tagM[1][0].toUpperCase() + tagM[1].slice(1); text = text.replace(tagM[0], ' '); }
  const t12 = text.match(/(?:^|\s)(\d{1,2})(?:[:.\s]([0-5]\d))?\s?(am|pm)\b/i);
  const t24 = !t12 ? text.match(/(?:^|\s)([01]?\d|2[0-3]):([0-5]\d)\b/) : null;
  if (t12) {
    let h = parseInt(t12[1], 10), m = t12[2] ? parseInt(t12[2], 10) : 0;
    const ap = t12[3].toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h <= 23 && m <= 59) { reminder_time = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`; text = text.replace(t12[0], ' '); }
  } else if (t24) {
    reminder_time = `${String(parseInt(t24[1],10)).padStart(2,'0')}:${t24[2]}`; text = text.replace(t24[0], ' ');
  }
  const now = new Date();
  if (/(?:^|\s)tomorrow\b/i.test(text)) {
    const d = new Date(now); d.setDate(d.getDate() + 1); due_date = d.toISOString().slice(0, 10);
    text = text.replace(/(?:^|\s)tomorrow\b/ig, ' ');
  } else if (/(?:^|\s)today\b/i.test(text)) {
    due_date = now.toISOString().slice(0, 10); text = text.replace(/(?:^|\s)today\b/ig, ' ');
  }
  return { title: text.replace(/\s+/g, ' ').trim() || raw.trim(), due_date, reminder_time, priority, tag };
}

async function addTask(rawTitle) {
  const trimmed = rawTitle.trim();
  if (!trimmed) return;
  const parsed = parseMagicTask(trimmed);
  const tempId = 'local-' + Date.now();
  const payload = {
    title: parsed.title,
    priority: parsed.priority,
    tag: parsed.tag,
    due_date: parsed.due_date,
    reminder_time: parsed.reminder_time,
    remind_before_min: parsed.reminder_time ? 10 : 0,
  };
  const tempTask = { id: tempId, ...payload, is_done: false };
  state.tasks.unshift(tempTask);
  saveState();
  render();

  try {
    const res = await apiFetch('/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Failed');
    const data = await res.json();
    const idx = state.tasks.findIndex(t => t.id === tempId);
    if (idx !== -1 && data.task) state.tasks[idx] = data.task;
    state.etag = '';
    saveState();
    render();
    setBadge('Added');
  } catch {
    enqueue({ path: '/tasks', method: 'POST', body: payload });
  }
}

function render() {
  const todayRoutines = (state.routines || []).filter(r => r.is_today !== false);
  if (activeHudTab === 'routine') {
    const rDone = todayRoutines.filter(r => r.is_done_today).length;
    document.getElementById('progress-label').textContent = `${rDone}/${todayRoutines.length}`;
  } else {
    const done = state.tasks.filter(t => t.is_done).length;
    document.getElementById('progress-label').textContent = `${done}/${state.tasks.length}`;
  }

  document.getElementById('tab-tasks').classList.toggle('active', activeHudTab === 'tasks');
  document.getElementById('tab-routine').classList.toggle('active', activeHudTab === 'routine');
  document.getElementById('task-list').classList.toggle('hidden', activeHudTab !== 'tasks');
  document.getElementById('routine-list').classList.toggle('hidden', activeHudTab !== 'routine');

  const routineList = document.getElementById('routine-list');
  if (routineList) {
    if (!todayRoutines.length) {
      routineList.innerHTML = `<div style="color:#94a3b8;font-size:12px;padding:12px 4px;">No daily routines yet. Enable a Starter Pack in EasyFIE /todo.</div>`;
    } else {
      routineList.innerHTML = todayRoutines.map(r => {
        const time = r.reminder_time ? `<span class="time-chip">${escapeHtml(r.reminder_time)}</span>` : '';
        const streak = r.current_streak > 0 ? `<span class="streak-chip">🔥${r.current_streak}d</span>` : '';
        return `
          <div class="task-item ${r.is_done_today ? 'done' : ''}" data-routine-id="${r.id}">
            <div class="task-left">
              <span class="task-check">${r.is_done_today ? '✓' : ''}</span>
              <span class="task-title">${escapeHtml(r.title)}</span>
            </div>
            <div class="task-meta">${time}${streak}</div>
          </div>
        `;
      }).join('');
    }
  }

  const list = document.getElementById('task-list');
  if (!state.tasks.length) {
    list.innerHTML = `<div style="color:#94a3b8;font-size:12px;padding:12px 4px;">No tasks yet. Add one above or connect EasyFIE.</div>`;
  } else {
    list.innerHTML = state.tasks.map(t => {
      const srcLabel = t.source_type === 'ticket' ? 'Ticket ↗' : (t.source_type === 'order' ? 'Order ↗' : 'Chat ↗');
      const src = t.source_url
        ? `<a class="source-chip" href="${escapeHtml(t.source_url)}" data-ext-url="${escapeHtml(t.source_url)}">${srcLabel}</a>`
        : '';
      const due = t.due_date ? `<span class="due-chip">${escapeHtml(String(t.due_date).slice(5, 10))}</span>` : '';
      const time = t.reminder_time ? `<span class="time-chip">⏰${escapeHtml(t.reminder_time)}</span>` : '';
      const star = t.priority === 1 && !t.is_done ? '<span class="star">★</span>' : '';
      return `
        <div class="task-item ${t.is_done ? 'done' : ''}" data-id="${t.id}">
          <div class="task-left">
            <span class="task-check">${t.is_done ? '✓' : ''}</span>
            <span class="task-title">${escapeHtml(t.title)}</span>
          </div>
          <div class="task-meta">${src}${time}${due}${star}</div>
        </div>
      `;
    }).join('');
  }

  const widgetStrip = document.getElementById('widget-strip');
  if (widgetStrip) {
    const widgets = state.widgets || [];
    if (!widgets.length) {
      widgetStrip.classList.add('hidden');
    } else {
      widgetStrip.classList.remove('hidden');
      widgetStrip.innerHTML = widgets.map(w => {
        const d = w.data || {};
        if (w.widget_type === 'weather' && d.temp_c != null) {
          return `<div class="widget-chip">🌤 <strong>${escapeHtml(d.city)}</strong> ${d.temp_c}°C</div>`;
        }
        if (w.widget_type === 'crypto' && d.price_usd != null) {
          const sign = (d.change_24h ?? 0) >= 0 ? '+' : '';
          return `<div class="widget-chip">₿ <strong>${escapeHtml(d.symbol)}</strong> $${Number(d.price_usd).toLocaleString()} (${sign}${d.change_24h ?? 0}%)</div>`;
        }
        if (w.widget_type === 'currency' && d.rate != null) {
          return `<div class="widget-chip">💱 <strong>${escapeHtml(d.pair)}</strong> ${d.rate}</div>`;
        }
        if (w.widget_type === 'calendar') {
          const evs = d.events || [];
          return evs.slice(0, 2).map(ev => {
            const join = ev.join_url ? `<a class="join-chip" href="${escapeHtml(ev.join_url)}" data-ext-url="${escapeHtml(ev.join_url)}">Join ↗</a>` : '';
            return `<div class="widget-chip full"><span>📅 <strong>${escapeHtml(ev.time)}</strong> ${escapeHtml(ev.title)}</span>${join}</div>`;
          }).join('');
        }
        if (w.widget_type === 'custom_json' && d.value) {
          return `<div class="widget-chip">📌 <strong>${escapeHtml(d.label || 'Focus')}:</strong> ${escapeHtml(d.value)}</div>`;
        }
        return '';
      }).filter(Boolean).join('');
      if (!widgetStrip.innerHTML) widgetStrip.classList.add('hidden');
    }
  }

  const notifSection = document.getElementById('notif-section');
  const notifList = document.getElementById('notif-list');
  if (!state.notifications.length) {
    notifSection.classList.add('hidden');
  } else {
    notifSection.classList.remove('hidden');
    notifList.innerHTML = state.notifications.slice(0, 3).map(n => `
      <div class="notif-item"><span class="notif-app">${escapeHtml(n.source_app)}:</span> ${escapeHtml(n.title)}</div>
    `).join('');
  }

  // Overdue rollover strip
  const todayStr = new Date().toISOString().slice(0, 10);
  const overdue = (state.tasks || []).filter(t => !t.is_done && t.due_date && t.due_date < todayStr);
  const overdueBar = document.getElementById('overdue-bar');
  if (overdueBar) {
    if (overdue.length > 0) {
      document.getElementById('overdue-text').textContent = `${overdue.length} overdue task${overdue.length > 1 ? 's' : ''}`;
      overdueBar.classList.remove('hidden');
    } else {
      overdueBar.classList.add('hidden');
    }
  }

  // Update 1-line Focus Pill content
  const topTask = (state.tasks || []).find(t => !t.is_done);
  const pillText = document.getElementById('pill-text');
  if (pillText) {
    pillText.textContent = pomoRunning
      ? (document.getElementById('pomo-label').textContent || 'Focus Session')
      : (topTask ? topTask.title : 'All tasks completed ✓');
  }
  const pillDone = document.getElementById('btn-pill-done');
  if (pillDone) pillDone.style.display = topTask ? '' : 'none';
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

// Event Listeners
document.getElementById('task-list').addEventListener('click', e => {
  const item = e.target.closest('.task-item');
  if (item) toggleTask(item.dataset.id);
});

document.getElementById('task-list').addEventListener('contextmenu', e => {
  const item = e.target.closest('.task-item');
  if (!item) return;
  e.preventDefault();
  ctxTaskId = item.dataset.id;
  const task = state.tasks.find(t => String(t.id) === String(ctxTaskId));
  document.getElementById('ctx-toggle-label').textContent = task?.is_done ? 'Mark as Pending' : 'Mark as Done';
  const menu = document.getElementById('ctx-menu');
  menu.style.left = Math.min(e.clientX, window.innerWidth - 175) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 145) + 'px';
  menu.classList.remove('hidden');
});

document.getElementById('ctx-menu').addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn || !ctxTaskId) return;
  const action = btn.dataset.action;
  document.getElementById('ctx-menu').classList.add('hidden');
  if (action === 'toggle') toggleTask(ctxTaskId);
  else if (action === 'focus') {
    const t = state.tasks.find(item => String(item.id) === String(ctxTaskId));
    startPomo(t ? t.title : 'Focus Session');
  }
  else if (action === 'priority') togglePriority(ctxTaskId);
  else if (action === 'tomorrow') moveToTomorrow(ctxTaskId);
  else if (action === 'delete') deleteTask(ctxTaskId);
});

document.addEventListener('click', () => document.getElementById('ctx-menu').classList.add('hidden'));

document.getElementById('add-form').addEventListener('submit', e => {
  e.preventDefault();
  const inp = document.getElementById('new-task-input');
  addTask(inp.value);
  inp.value = '';
});

document.getElementById('btn-sync').addEventListener('click', syncNow);
document.getElementById('btn-privacy').addEventListener('click', () => {
  persistHudRemote({ privacy_mode: !hud.privacy_mode });
});
document.getElementById('btn-pin').addEventListener('click', () => {
  persistHudRemote({ pin_mode: hud.pin_mode === 'top' ? 'desktop' : 'top' });
});
document.getElementById('btn-settings').addEventListener('click', () => {
  if (!config.token) {
    document.getElementById('connect-panel').classList.toggle('hidden');
    return;
  }
  document.getElementById('settings-panel').classList.toggle('hidden');
});

document.getElementById('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  const btn = document.getElementById('btn-login-submit');
  if (!email || !password) return;

  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Signing in...';
  try {
    const base = (config.apiBase || DEFAULT_API).replace(/\/$/, '');
    const res = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email, password, device: 'EasyToDo Desktop' }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      throw new Error(data.message || 'Invalid email or password.');
    }
    config.token = data.token;
    if (data.api_base) config.apiBase = data.api_base;
    if (data.user?.name) state.userName = data.user.name;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    document.getElementById('login-password').value = '';
    document.getElementById('connect-panel').classList.add('hidden');
    state.etag = '';
    saveState();
    applyHudUI();
    syncNow();
  } catch (err) {
    errEl.textContent = err.message || 'Sign in failed. Check connection.';
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
});

document.getElementById('btn-oneclick-connect').addEventListener('click', () => {
  const url = 'https://easyfie.com/todo?pair=desktop';
  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) {
    invoke('open_external_url', { url }).catch(() => window.open(url, '_blank'));
  } else {
    window.open(url, '_blank');
  }
  setBadge('Waiting...');
});

document.getElementById('toggle-autostart').addEventListener('change', async e => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  try {
    const enabled = await invoke('set_autostart', { enabled: e.target.checked });
    e.target.checked = !!enabled;
  } catch {}
});

document.getElementById('toggle-privacy-setting').addEventListener('change', e => {
  persistHudRemote({ privacy_mode: !!e.target.checked });
});

document.getElementById('btn-disconnect').addEventListener('click', () => {
  config.token = '';
  state.etag = '';
  state.userName = '';
  state.tasks = [];
  state.routines = [];
  state.notifications = [];
  state.widgets = [];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  saveState();
  document.getElementById('settings-panel').classList.add('hidden');
  document.getElementById('connect-panel').classList.remove('hidden');
  render();
  setBadge('Connect');
});

document.getElementById('input-opacity').addEventListener('input', e => {
  hud.opacity = parseFloat(e.target.value);
  applyHudUI();
});
document.getElementById('input-opacity').addEventListener('change', e => {
  persistHudRemote({ opacity: parseFloat(e.target.value) });
});
document.getElementById('select-pin').addEventListener('change', e => {
  persistHudRemote({ pin_mode: e.target.value });
});

document.getElementById('btn-clear-notifs').addEventListener('click', async () => {
  state.notifications = [];
  saveState();
  render();
  try { await apiFetch('/notifications/read', { method: 'POST' }); } catch {}
});

// Save window position after dragging
let posTimer = null;
document.querySelector('.hud-header').addEventListener('mouseup', () => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  clearTimeout(posTimer);
  posTimer = setTimeout(async () => {
    try {
      const [x, y] = await invoke('get_window_position');
      hud.position = { x, y };
      saveHud();
    } catch {}
  }, 400);
});

window.addEventListener('online', () => syncNow());

function handleDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'easytodo:') return false;
    const token = parsed.searchParams.get('token');
    const api = parsed.searchParams.get('api');
    if (!token) return false;

    config.token = token.trim();
    if (api && api.trim()) {
      config.apiBase = api.trim().replace(/\/$/, '');
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    document.getElementById('connect-panel').classList.add('hidden');
    document.getElementById('settings-panel').classList.add('hidden');
    state.etag = '';
    setBadge('Paired!');
    syncNow();
    return true;
  } catch (err) {
    console.error('Invalid deep link:', err);
    return false;
  }
}

async function initTauriBridge() {
  const tauri = window.__TAURI__;
  if (!tauri) return false;
  let pairedOnBoot = false;
  try {
    if (hud.position && typeof hud.position.x === 'number' && tauri.core?.invoke) {
      await tauri.core.invoke('set_window_position', { x: hud.position.x, y: hud.position.y }).catch(() => {});
    }
    if (tauri.core?.invoke) {
      const autoOn = await tauri.core.invoke('get_autostart').catch(() => true);
      const autoChk = document.getElementById('toggle-autostart');
      if (autoChk) autoChk.checked = !!autoOn;

      const pending = await tauri.core.invoke('take_pending_deep_link');
      if (pending) pairedOnBoot = handleDeepLink(pending);
    }
    if (tauri.event?.listen) {
      await tauri.event.listen('easytodo-deep-link', event => {
        if (event?.payload) handleDeepLink(event.payload);
      });
      await tauri.event.listen('easytodo-quick-add', () => {
        const inp = document.getElementById('new-task-input');
        if (inp) { inp.focus(); inp.select(); }
      });
      await tauri.event.listen('easytodo-toggle-privacy', () => {
        persistHudRemote({ privacy_mode: !hud.privacy_mode });
      });
      await tauri.event.listen('easytodo-ghost-changed', event => {
        const on = !!event?.payload;
        document.getElementById('hud').classList.toggle('ghost-on', on);
        const chk = document.getElementById('toggle-ghost-setting');
        if (chk) chk.checked = on;
        setBadge(on ? 'Ghost ON' : 'Synced');
      });
    }
  } catch (err) {
    console.error('Tauri bridge init error:', err);
  }
  return pairedOnBoot;
}

async function toggleRoutine(id) {
  const r = (state.routines || []).find(item => String(item.id) === String(id));
  if (!r) return;
  r.is_done_today = !r.is_done_today;
  saveState();
  render();

  if (activeAlarm && activeAlarm.kind === 'routine' && String(activeAlarm.id) === String(id) && r.is_done_today) {
    stopAlarm();
  }

  try {
    const res = await apiFetch(`/routines/${id}/toggle`, { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      if (data.routine) Object.assign(r, data.routine);
      state.etag = '';
      saveState();
      render();
      setBadge('Saved');
    }
  } catch {
    enqueue({ path: `/routines/${id}/toggle`, method: 'POST' });
  }
}

function playSoftPing() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [880, 1046].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.18);
      gain.gain.setValueAtTime(0.09, ctx.currentTime + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.18 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.18);
      osc.stop(ctx.currentTime + i * 0.18 + 0.16);
    });
  } catch {}
}

function triggerHHMM(reminderTime, beforeMin) {
  if (!reminderTime || !reminderTime.includes(':')) return null;
  const [h, m] = reminderTime.split(':').map(Number);
  let total = (h * 60 + m) - (Number(beforeMin) || 0);
  if (total < 0) total += 24 * 60;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function fireAlarm(alarm) {
  activeAlarm = alarm;
  document.getElementById('routine-alert-text').textContent = alarm.label;
  document.getElementById('routine-alert').classList.remove('hidden');
  playSoftPing();
  clearInterval(alarmRingTimer);
  let pulses = 0;
  alarmRingTimer = setInterval(() => {
    pulses++;
    if (pulses >= 3 || !activeAlarm) { clearInterval(alarmRingTimer); return; }
    playSoftPing();
  }, 2200);
}

function stopAlarm() {
  clearInterval(alarmRingTimer);
  activeAlarm = null;
  document.getElementById('routine-alert').classList.add('hidden');
}

function checkAllAlarms() {
  const now = new Date();
  const nowTs = now.getTime();
  const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const todayKey = now.toISOString().slice(0, 10);
  const dayShort = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'][now.getDay()];

  const dueSnoozeIdx = snoozedAlarms.findIndex(s => s.fireAt <= nowTs);
  if (dueSnoozeIdx !== -1) {
    const s = snoozedAlarms.splice(dueSnoozeIdx, 1)[0];
    fireAlarm(s.alarm);
    return;
  }

  for (const t of (state.tasks || [])) {
    if (t.is_done || !t.reminder_time) continue;
    const matchesDate = !t.due_date || t.due_date === todayKey;
    const matchesRec = t.recurrence === 'daily' || (t.recurrence && t.recurrence.split(',').includes(dayShort));
    if (!matchesDate && !matchesRec) continue;
    const fireAt = triggerHHMM(t.reminder_time, t.remind_before_min || 0);
    const key = `task:${t.id}:${todayKey}:${fireAt}`;
    if (fireAt === currentHHMM && !alertedKeys[key]) {
      alertedKeys[key] = true;
      const pre = t.remind_before_min > 0 ? `(-${t.remind_before_min}m)` : '';
      fireAlarm({ kind: 'task', id: t.id, label: `⏰ ${t.reminder_time}${pre} — ${t.title}` });
      return;
    }
  }

  for (const r of (state.routines || [])) {
    if (r.is_today === false || r.reminder_enabled === false || r.is_done_today || !r.reminder_time) continue;
    const fireAt = triggerHHMM(r.reminder_time, r.remind_before_min ?? 10);
    const key = `routine:${r.id}:${todayKey}:${fireAt}`;
    if (fireAt === currentHHMM && !alertedKeys[key]) {
      alertedKeys[key] = true;
      const pre = (r.remind_before_min ?? 10) > 0 ? `(-${r.remind_before_min ?? 10}m)` : '';
      fireAlarm({ kind: 'routine', id: r.id, label: `⏰ ${r.reminder_time}${pre} — ${r.title}` });
      return;
    }
  }
}

document.getElementById('tab-tasks').addEventListener('click', () => {
  activeHudTab = 'tasks';
  render();
});
document.getElementById('tab-routine').addEventListener('click', () => {
  activeHudTab = 'routine';
  render();
});
document.getElementById('routine-list').addEventListener('click', e => {
  const item = e.target.closest('.task-item');
  if (item && item.dataset.routineId) toggleRoutine(item.dataset.routineId);
});
document.getElementById('btn-alert-done').addEventListener('click', () => {
  if (!activeAlarm) return;
  const a = activeAlarm;
  stopAlarm();
  if (a.kind === 'task') toggleTask(a.id);
  else toggleRoutine(a.id);
});
document.getElementById('btn-alert-snooze').addEventListener('click', () => {
  if (!activeAlarm) return;
  const a = activeAlarm;
  stopAlarm();
  snoozedAlarms.push({ alarm: a, fireAt: Date.now() + 5 * 60 * 1000 });
});
document.getElementById('btn-alert-dismiss').addEventListener('click', stopAlarm);

// 25-Min Pomodoro Focus Timer
let pomoSeconds = 25 * 60;
let pomoRunning = false;
let pomoInterval = null;

function renderPomo() {
  const m = String(Math.floor(pomoSeconds / 60)).padStart(2, '0');
  const s = String(pomoSeconds % 60).padStart(2, '0');
  const txt = `${m}:${s}`;
  document.getElementById('pomo-time').textContent = txt;
  document.getElementById('btn-pomo-toggle').textContent = pomoRunning ? 'Pause' : 'Resume';
  document.getElementById('btn-pomo').classList.toggle('active', pomoRunning);
  const pillTimer = document.getElementById('pill-timer');
  if (pillTimer) {
    pillTimer.textContent = txt;
    pillTimer.classList.toggle('hidden', !pomoRunning);
  }
}

function startPomo(label = 'Deep Focus') {
  clearInterval(pomoInterval);
  pomoSeconds = 25 * 60;
  pomoRunning = true;
  document.getElementById('pomo-label').textContent = label;
  document.getElementById('pomo-bar').classList.remove('hidden');
  renderPomo();
  pomoInterval = setInterval(() => {
    if (pomoSeconds > 0) {
      pomoSeconds--;
      renderPomo();
    } else {
      clearInterval(pomoInterval);
      pomoRunning = false;
      renderPomo();
      playSoftPing();
      setBadge('Focus Done!');
    }
  }, 1000);
}

document.getElementById('btn-pomo').addEventListener('click', () => {
  const bar = document.getElementById('pomo-bar');
  if (bar.classList.contains('hidden')) startPomo('Deep Focus');
  else bar.classList.add('hidden');
});
document.getElementById('btn-pomo-toggle').addEventListener('click', () => {
  if (pomoRunning) {
    clearInterval(pomoInterval);
    pomoRunning = false;
  } else {
    pomoRunning = true;
    pomoInterval = setInterval(() => {
      if (pomoSeconds > 0) { pomoSeconds--; renderPomo(); }
      else { clearInterval(pomoInterval); pomoRunning = false; renderPomo(); playSoftPing(); }
    }, 1000);
  }
  renderPomo();
});
document.getElementById('btn-pomo-stop').addEventListener('click', () => {
  clearInterval(pomoInterval);
  pomoRunning = false;
  document.getElementById('pomo-bar').classList.add('hidden');
  document.getElementById('btn-pomo').classList.remove('active');
});

// Focus Pill (1-Line Compact Mode)
async function setCompactMode(compact) {
  document.getElementById('hud').classList.toggle('hidden', compact);
  document.getElementById('focus-pill').classList.toggle('hidden', !compact);
  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) await invoke('set_compact_mode', { compact }).catch(() => {});
  render();
}
document.getElementById('btn-compact').addEventListener('click', () => setCompactMode(true));
document.getElementById('btn-pill-expand').addEventListener('click', () => setCompactMode(false));
document.getElementById('btn-pill-done').addEventListener('click', () => {
  const topTask = (state.tasks || []).find(t => !t.is_done);
  if (topTask) toggleTask(topTask.id);
});

// Ghost Mode (Click-through)
document.getElementById('toggle-ghost-setting').addEventListener('change', e => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) invoke('set_ghost_mode', { enabled: !!e.target.checked }).catch(() => {});
});

// Overdue Rollover
document.getElementById('btn-rollover').addEventListener('click', async () => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const overdue = (state.tasks || []).filter(t => !t.is_done && t.due_date && t.due_date < todayStr);
  for (const t of overdue) {
    t.due_date = todayStr;
    try {
      await apiFetch(`/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ due_date: todayStr }) });
    } catch {
      enqueue({ path: `/tasks/${t.id}`, method: 'PATCH', body: { due_date: todayStr } });
    }
  }
  state.etag = '';
  saveState();
  render();
  setBadge('Moved!');
});

// Open external links cleanly in default browser
document.addEventListener('click', e => {
  const link = e.target.closest('[data-ext-url]');
  if (!link) return;
  e.preventDefault();
  e.stopPropagation();
  const url = link.dataset.extUrl;
  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) invoke('open_external_url', { url }).catch(() => window.open(url, '_blank'));
  else window.open(url, '_blank');
});

// Check GitHub Releases for newer version (zero-key auto-update prompt)
let latestReleaseUrl = 'https://github.com/nizam2001/easytodo/releases/latest';
async function checkForAppUpdate() {
  try {
    const res = await fetch('https://api.github.com/repos/nizam2001/easytodo/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return;
    const rel = await res.json();
    const tag = String(rel.tag_name || '').replace(/^v/, '');
    if (tag && tag !== APP_VERSION) {
      latestReleaseUrl = rel.html_url || latestReleaseUrl;
      document.getElementById('update-text').textContent = `Update v${tag} available`;
      document.getElementById('update-banner').classList.remove('hidden');
    }
  } catch {}
}

document.getElementById('btn-update-download').addEventListener('click', () => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) invoke('open_external_url', { url: latestReleaseUrl }).catch(() => window.open(latestReleaseUrl, '_blank'));
  else window.open(latestReleaseUrl, '_blank');
});

// Boot
applyHudUI();
render();
initTauriBridge().then(paired => {
  if (!paired) syncNow();
});
setInterval(syncNow, SYNC_INTERVAL_MS);
setInterval(checkAllAlarms, 20 * 1000);
checkAllAlarms();
setTimeout(checkForAppUpdate, 4000);
