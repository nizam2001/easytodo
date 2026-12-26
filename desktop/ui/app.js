// EasyFIE To-Do Ultra-Lightweight Desktop Overlay Client
// 5-minute ETag 304 polling + Instant Optimistic Right-Click Writes

const STORAGE_KEY = 'easytodo_config_v1';
const CACHE_KEY = 'easytodo_cache_v1';
const SYNC_INTERVAL_MS = 5 * 60 * 1000;

let config = loadJson(STORAGE_KEY, {
  apiBase: 'http://easyfie-new.test/api/v1/todo',
  token: '',
});

let state = loadJson(CACHE_KEY, {
  etag: '',
  tasks: [],
  notifications: [],
});

let ctxTaskId = null;

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function saveState() {
  localStorage.setItem(CACHE_KEY, JSON.stringify(state));
}

function setBadge(text) {
  document.getElementById('sync-badge').textContent = text;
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

async function syncNow() {
  if (!config.token) {
    setBadge('Unpaired');
    document.getElementById('settings-panel').classList.remove('hidden');
    return;
  }
  setBadge('Syncing...');
  try {
    const headers = state.etag ? { 'If-None-Match': state.etag } : {};
    const res = await apiFetch('/overlay-sync', { method: 'GET', headers });
    if (res.status === 304) {
      setBadge('Synced (304)');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.etag = res.headers.get('ETag') || data.etag || '';
    state.tasks = data.tasks || [];
    state.notifications = data.notifications || [];
    saveState();
    render();
    setBadge('Synced');
  } catch (err) {
    console.error(err);
    setBadge('Offline');
  }
}

async function toggleTask(id) {
  const task = state.tasks.find(t => t.id === id);
  if (!task) return;
  const next = !task.is_done;
  task.is_done = next;
  saveState();
  render();

  try {
    await apiFetch(`/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_done: next }),
    });
    state.etag = '';
    setBadge('Saved');
  } catch {
    task.is_done = !next;
    render();
    setBadge('Retry needed');
  }
}

async function togglePriority(id) {
  const task = state.tasks.find(t => t.id === id);
  if (!task) return;
  const next = task.priority === 1 ? 0 : 1;
  task.priority = next;
  saveState();
  render();
  try {
    await apiFetch(`/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ priority: next }),
    });
    state.etag = '';
  } catch {
    task.priority = next === 1 ? 0 : 1;
    render();
  }
}

async function deleteTask(id) {
  const prev = [...state.tasks];
  state.tasks = state.tasks.filter(t => t.id !== id);
  saveState();
  render();
  try {
    await apiFetch(`/tasks/${id}`, { method: 'DELETE' });
    state.etag = '';
  } catch {
    state.tasks = prev;
    render();
  }
}

async function addTask(title) {
  if (!title.trim()) return;
  try {
    const res = await apiFetch('/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: title.trim() }),
    });
    if (!res.ok) throw new Error('Failed');
    const data = await res.json();
    state.tasks.unshift(data.task);
    state.etag = '';
    saveState();
    render();
    setBadge('Added');
  } catch {
    setBadge('Add failed');
  }
}

function render() {
  const done = state.tasks.filter(t => t.is_done).length;
  document.getElementById('progress-label').textContent = `${done}/${state.tasks.length}`;

  const list = document.getElementById('task-list');
  if (!state.tasks.length) {
    list.innerHTML = `<div style="color:#94a3b8;font-size:12px;padding:12px 4px;">No tasks yet. Add one above or connect EasyFIE.</div>`;
  } else {
    list.innerHTML = state.tasks.map(t => `
      <div class="task-item ${t.is_done ? 'done' : ''}" data-id="${t.id}">
        <div class="task-left">
          <span class="task-check">${t.is_done ? '✓' : ''}</span>
          <span class="task-title">${escapeHtml(t.title)}</span>
        </div>
        ${t.priority === 1 && !t.is_done ? '<span class="star">★</span>' : ''}
      </div>
    `).join('');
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
  const task = state.tasks.find(t => t.id === ctxTaskId);
  document.getElementById('ctx-toggle-label').textContent = task?.is_done ? 'Mark as Pending' : 'Mark as Done';
  const menu = document.getElementById('ctx-menu');
  menu.style.left = Math.min(e.clientX, window.innerWidth - 165) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 115) + 'px';
  menu.classList.remove('hidden');
});

document.getElementById('ctx-menu').addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn || !ctxTaskId) return;
  const action = btn.dataset.action;
  document.getElementById('ctx-menu').classList.add('hidden');
  if (action === 'toggle') toggleTask(ctxTaskId);
  else if (action === 'priority') togglePriority(ctxTaskId);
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
document.getElementById('btn-settings').addEventListener('click', () => {
  document.getElementById('input-api').value = config.apiBase;
  document.getElementById('input-token').value = config.token;
  document.getElementById('settings-panel').classList.toggle('hidden');
});

document.getElementById('btn-save-settings').addEventListener('click', () => {
  config.apiBase = document.getElementById('input-api').value.trim() || 'http://easyfie-new.test/api/v1/todo';
  config.token = document.getElementById('input-token').value.trim();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  document.getElementById('settings-panel').classList.add('hidden');
  state.etag = '';
  syncNow();
});

document.getElementById('btn-clear-notifs').addEventListener('click', async () => {
  state.notifications = [];
  saveState();
  render();
  try { await apiFetch('/notifications/read', { method: 'POST' }); } catch {}
});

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

async function initDeepLink() {
  const tauri = window.__TAURI__;
  if (!tauri) return false;
  let pairedOnBoot = false;
  try {
    if (tauri.core?.invoke) {
      const pending = await tauri.core.invoke('take_pending_deep_link');
      if (pending) pairedOnBoot = handleDeepLink(pending);
    }
    if (tauri.event?.listen) {
      await tauri.event.listen('easytodo-deep-link', event => {
        if (event?.payload) handleDeepLink(event.payload);
      });
    }
  } catch (err) {
    console.error('Deep-link init error:', err);
  }
  return pairedOnBoot;
}

// Boot
render();
initDeepLink().then(paired => {
  if (!paired) syncNow();
});
setInterval(syncNow, SYNC_INTERVAL_MS);
