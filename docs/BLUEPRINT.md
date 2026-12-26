# Master Blueprint: EasyToDo (EasyFie Integrated To-Do & Smart Desktop Overlay)

> **Ecosystem Alignment:** Built strictly under `ECOSYSTEM_ARCHITECTURE_CONTRACT.md`  
> **Mother Cloud & Backend:** `EasyFie` (`e:\laragon\www\easyfie-new` → `https://easyfie.com`, Laravel 13.8 + Sanctum 4 + MySQL + Tailwind v4 + Alpine.js)  
> **Client Repository (Desktop `.exe` + Mobile `.apk`):** `e:\laragon\www\easytodo`  
> **Product UI Language:** **100% English** (modular & i18n-ready for future customization)  
> **Design System (Strictly EasyFIE Native):** Primary Teal `#00a19b` (Hover `#008883`, Pill `rgba(0,161,155,0.1)`), Font `Outfit`, Icons `Material Symbols Rounded`, Light (`bg-slate-50` / `bg-white`) & Dark (`bg-slate-950` / `bg-slate-900`) theme parity.

---

## 1. Strategic Architecture: Zero Extra Login, Zero Extra Server Cost

```mermaid
flowchart LR
    subgraph EasyFie["EasyFie Mother Cloud (Laravel 13 + MySQL + Sanctum)"]
        Sidebar["Left Sidebar: To-Do (/todo)"]
        Auth["Existing Session + Sanctum Bearer Token"]
        TodoAPI["/api/v1/todo/* + /overlay-sync (ETag 304)"]
        WidgetHub["Server-Side Widget Hub (Cached in DB/Redis)"]
        Notif["EasyFie + MyClicky + EasyID Alerts"]
    end

    subgraph External["Third-Party Sources"]
        GCal["Google Calendar API"]
        Weather["Open-Meteo (Weather)"]
        Market["Stocks / Crypto API"]
    end

    subgraph EasyToDoRepo["e:\laragon\www\easytodo (Client Repo)"]
        Desktop["Windows Overlay .exe (Tauri v2 + Rust)"]
        Mobile["Mobile App + Home Widget .apk (Android/iOS)"]
    end

    GCal --> WidgetHub
    Weather --> WidgetHub
    Market --> WidgetHub
    WidgetHub --> TodoAPI
    Notif --> TodoAPI
    Auth --> TodoAPI

    Sidebar -- "1-Click Deep Link (easytodo://pair)" --> Desktop
    Sidebar -- "1-Scan QR Pairing" --> Mobile
    TodoAPI -- "5-Min Poll (<= 5KB JSON)" --> Desktop
    Desktop -- "Optimistic Right-Click PATCH" --> TodoAPI
    Mobile <--> TodoAPI
```

### Core Advantages
1. **No New Login:** Users are already signed in to EasyFie Web. Clicking **`To-Do`** in the left sidebar opens the full workspace.
2. **1-Click Desktop & Mobile Pairing:** Clicking **`Connect Desktop Overlay`** inside EasyFie `/todo` triggers `easytodo://pair?token=<sanctum_token>` so `.exe` pairs automatically without re-entering passwords. Mobile pairs via QR scan.
3. **Zero Extra Hosting Cost:** Runs on existing **Contabo VPS + aaPanel + EasyFie MySQL + Sanctum + Redis**.
4. **Native Ecosystem Notifications:** EasyFie messages/orders + MyClicky/EasyID webhook alerts flow directly into the Desktop Overlay.

---

## 2. Two-Part Split (Which Code Goes Where)

### Part A: Inside `e:\laragon\www\easyfie-new` (EasyFie Web + Backend SSOT)
1. **Left Sidebar Button:**
   - File: `resources/views/layouts/partials/sidebar.blade.php` (and `pages/my-dashboard/partials/sidebar.blade.php`)
   - Menu Item: **`To-Do`** (Material Symbol icon: `task_alt`) → route `/todo`
2. **Web UI (100% English — Native `@extends('layouts.app')`, Blade + Tailwind v4 + Alpine.js):**
   - Inherits EasyFie's exact existing Navbar, Logo, Left Sidebar (`layouts/partials/sidebar.blade.php`), Dark/Light theme, and 3-column layout shell — zero custom/detached chrome.
   - **Center Main Body (`/todo`):** Clean, focused exclusively on **Add Task + To-Do Task List** (All/Pending/Done filters, priority, right-click/click Done, Connect Desktop `.exe` trigger).
   - **Right Column (Reserved Empty Slot):** Dedicated empty right sidebar space (`hidden xl:block w-80 flex-shrink-0`) reserved for future modules/widgets.
   - `/todo/widgets` & `/todo/integrations` — Accessible via clean tabs/modals when configuring Google Calendar, Desktop `.exe` pairing, Mobile `.apk` QR, and Overlay Widgets.
3. **Laravel Backend API (`/api/v1/todo/*` — Sanctum Protected):**
   - `GET /api/v1/todo/overlay-sync` — Single bundled payload (Tasks + Next Calendar Events + Unread Notifications + Cached Widgets) with **`ETag` / `304 Not Modified`**.
   - `POST /api/v1/todo/tasks` — Create task.
   - `PATCH /api/v1/todo/tasks/{id}` — Instant optimistic update (`is_done`, `priority`, `title`, `due_date`).
   - `DELETE /api/v1/todo/tasks/{id}` — Delete task.
   - `GET / POST / PATCH /api/v1/todo/widgets` — User widget config.
   - `POST /api/v1/todo/pair-token` — Issue scoped Sanctum Personal Access Token (`abilities: ['todo:sync']`) for Desktop/Mobile pairing.
   - `POST /api/v1/todo/webhooks/{secret}` — Inbound alert from external apps / Zapier / n8n.

### Part B: Inside `e:\laragon\www\easytodo` (Dedicated Lightweight Client Repo)
```text
e:\laragon\www\easytodo\
├── .antigravityignore          # node_modules, target, dist, build
├── README.md
├── docs/
│   └── BLUEPRINT.md
├── desktop/                    # Tauri v2 (Windows .exe / macOS .dmg)
│   ├── ui/                     # Pure Vanilla HTML/CSS/JS (<15KB, 100% English, ultra-low RAM)
│   │   ├── index.html          # Transparent HUD (Tasks + Calendar + Notifs + Widgets)
│   │   ├── app.js              # 5-min ETag sync, Right-Click Done, Offline queue
│   │   └── styles.css          # Glassmorphism + Opacity + Theme variables
│   └── src-tauri/
│       ├── tauri.conf.json     # transparent:true, decorations:false, skipTaskbar:true
│       └── src/
│           ├── main.rs         # Deep link (easytodo://pair) + Global Hotkey
│           ├── tray.rs         # System Tray (Open EasyFie, Settings, Privacy Mode, Quit)
│           ├── desktop_pin.rs  # Win32 HWND_BOTTOM / WorkerW wallpaper pin
│           └── win_notifs.rs   # WinRT UserNotificationListener (WhatsApp/PC apps)
└── mobile/                     # Phase 4: Android .apk + iOS .ipa
    ├── app/                    # Full-screen mobile UI (Expo / React Native)
    ├── android-widget/         # Kotlin Jetpack Glance (Tap-to-Done Home Widget + Full Screen button)
    └── ios-widget/             # Swift WidgetKit + AppIntent
```

---

## 3. MySQL Database Migrations (Inside `easyfie-new`)

All tables reference EasyFie's `users.id`:

1. **`todo_tasks`:** `id`, `user_id`, `title`, `is_done`, `priority` (0/1/2), `tag`, `due_date`, `recurrence` (`daily`/`weekly`/null), `sort_order`, `completed_at`, `timestamps`.
2. **`todo_hud_settings`:** `user_id` (unique), `opacity` (0.35–0.95), `pin_mode` (`desktop`/`top`), `sync_interval_sec` (default `300`), `privacy_mode` (bool), `theme` (`obsidian`/`frost`/`minimal`), `position_json` (`x`, `y`, `monitor`), `webhook_secret`.
3. **`todo_user_widgets`:** `id`, `user_id`, `widget_type` (`weather`, `stock`, `crypto`, `currency`, `custom_json`), `is_enabled`, `config_json`, `sort_order`.
4. **`todo_widget_cache`:** `cache_key` (PK, e.g. `weather:23.81,90.41`), `payload_json`, `expires_at` — shared cache across users to minimize external API calls.
5. **`todo_integrations`:** `id`, `user_id`, `provider` (`google_calendar`), `access_token` (Laravel `encrypted` cast), `refresh_token` (`encrypted`), `expires_at`.

---

## 4. Complete Feature List (100% English UI)

### Core Features
- **Auto-Start Transparent Desktop HUD:** Auto-starts on Windows boot, hidden from Taskbar (`skipTaskbar: true`), accessible via System Tray.
- **Right-Click Task Menu:** Right-click on any task → `Mark as Done`, `High Priority`, `Move to Tomorrow`, `Delete`.
- **5-Min Smart Sync + Instant Write:** `GET /api/v1/todo/overlay-sync` every 5 minutes (`ETag 304`), instant optimistic UI + `PATCH` on edits.
- **Real-Time Notifications:**
  - EasyFie / MyClicky / EasyID ecosystem alerts (server-side).
  - Windows PC apps (WhatsApp Desktop, Browser, Telegram) via WinRT `UserNotificationListener` + App Allowlist.
  - Phone → PC bridge (Phase 4, Android `NotificationListenerService`).
- **Google Calendar:** Today's upcoming meetings + live countdown + 1-click `Join`.
- **Customizable Third-Party Widgets:** Weather (Open-Meteo), Stocks/Crypto, Currency, Custom JSON/Webhook card.
- **Mobile Widget + Full Screen:** Direct tap-to-done Home Screen Widget + 1-tap Full-Screen expand.

### CTO & PM Value-Adds
- **Privacy / Screen-Share Mode:** 1-click System Tray / hotkey toggle to blur/hide personal notifications during screen sharing.
- **Global Quick-Add Hotkey (`Ctrl + Shift + Space`):** Add a task from any app in 1 second.
- **Click-Through Lock Mode:** Pass mouse clicks through empty HUD areas (`set_ignore_cursor_events`).
- **Offline Queue:** Local storage queue when offline; auto-syncs on reconnect.
- **Plan Gating Ready:** Ready for EasyFie Free vs Pro widget limits via Spatie Permission.

---

## 5. Performance & RAM Guardrails

- **Desktop `.exe` Installer:** ~3–5 MB (Tauri v2)
- **Desktop Idle RAM:** **20–35 MB** (Pure Vanilla HTML/CSS/JS inside `desktop/ui/`)
- **Idle CPU:** **< 0.5%**
- **Sync Payload:** **≤ 5 KB** every 5 minutes (`0 bytes` body on `304 Not Modified`)

---

## 6. Known Platform Barriers & Mitigations

1. **Windows SmartScreen Warning (Public `.exe`):** Use Azure Trusted Signing (~$10/mo) before public release.
2. **Windows `UserNotificationListener`:** Requires MSIX packaging on some Windows builds; keep EasyFie/Webhook alerts API-driven (zero OS restriction) and package MSIX for full Windows toast capture.
3. **iOS Restrictions:** Apple blocks third-party apps from reading other apps' notifications (Phone→PC bridge is Android-only). Launch Windows `.exe` + Android `.apk` first; add iOS later.
4. **Android Battery Killers (Xiaomi/Samsung/Oppo):** Use `WorkManager` + foreground-safe HTTP call on widget tap + refresh on screen unlock.
5. **Google Calendar OAuth Verification:** Works immediately in Test mode (up to 100 users); submit for Google verification 2–3 weeks before public launch.
6. **Contabo VPS Scale:** Cache per-user `etag` hash in Redis so unchanged 5-min polls return `304 Not Modified` in ~2ms without hitting MySQL.

---

## 7. Execution Roadmap

- **Sprint 1 (Days 1–3) — EasyFie Backend & Left Sidebar:** Migrations, `/api/v1/todo/*` Sanctum endpoints (`ETag 304`), Left Sidebar `To-Do` button, 100% English `/todo` Blade/Alpine.js workspace, `easytodo://pair` token issuer.
- **Sprint 2 (Days 4–6) — Desktop Overlay `.exe` v1 (`e:\laragon\www\easytodo\desktop`):** Tauri v2 + Vanilla HUD, autostart, frameless transparent window, System Tray, Win32 Desktop Pin, Opacity slider, Right-Click Done, 5-min sync, deep-link auto-login. *(Personal dogfooding milestone.)*
- **Sprint 3 (Week 2) — Calendar, Notifications & Widget Hub:** Google Calendar OAuth, WinRT notification listener + Privacy Mode, cached Weather/Stocks/Custom Webhook widgets.
- **Sprint 4 (Week 3–4) — Mobile `.apk` + Interactive Home Widget (`e:\laragon\www\easytodo\mobile`):** Full-screen mobile app + Kotlin Glance interactive widget + QR pairing + Android Phone→PC bridge.
- **Sprint 5 (Week 5) — Public Rollout:** Code signing, `tauri-plugin-updater`, public downloads in EasyFie `/todo`, aaPanel production deploy (`git pull origin main && php artisan migrate --force`).
