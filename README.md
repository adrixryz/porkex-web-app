# Porkex — Frontend

Porkex v1.2.0 is a personal finance tracker for accounts, savings goals, income, expenses, categories, daily/weekly/monthly/yearly budgets and recurring payments, with charts to follow your spending. It works in a PC browser and as an installable Android PWA, with offline recovery and synchronization. Sync Center shows when this device has downloaded the data it needs to work offline. Settings supports English and Spanish, transaction CSV imports/exports and full account-data JSON backups/restores. Language is saved with the account and changes made offline synchronize when connectivity returns.

Built with Vue 3, TypeScript and Vuetify. The API is maintained in [porkex-backend](https://github.com/adrixryz/porkex-backend).

## Working locally

Sign in while the API is available and open **Pending Changes** in the top bar. Wait for **Offline data ready** before disconnecting for the first time. This browser stores the working catalogs, profile and transaction history locally. Use the same browser profile and origin when reopening the app. Keep site storage intact while changes are pending.

The financial day follows the account time zone, including offline and while traveling. New users start with the browser’s time zone, and existing accounts default to `America/Lima`. Change it in **Settings → Preferences → Time zone**. Calendar dates already recorded stay unchanged.

Daily reads and filters use the local copy. A clock marks a saved movement awaiting confirmation. The Pending Changes panel lists queued operations and any rejected change requiring correction. The app attempts to send saved changes in order and refresh local data after each save. If a change is rejected, review it in Pending Changes before sending later changes.

On supported browsers, the service worker can finish uploads and download a fresh copy after the last window closes. It uses IndexedDB to store the pending work and a temporary copy of the active session token. Completed downloads are applied when the app resumes. Background Sync requires HTTPS or localhost and depends on browser scheduling, connectivity and a valid session. If the browser suspends retries, reopen the app to resume.

Recurring rules can be created, edited or deleted offline. Each frequency starts at the first scheduled midnight **after** the save day in the account time zone. A monthly rule starting December 12 and saved on December 12 first runs January 12. Each day processes income before expenses. A downloaded workspace projects due movements locally and reconciles them against the server by rule and calendar day. Edits preserve existing movements, and deletion detaches them from the rule. If both the app and the server are asleep, they catch up when they resume.

New budgets need server-assigned IDs before dependent actions are available. Authentication, security changes, CSV transfers and full backup or restore require a connection.

## Run locally

Use Node 26.12.1 (see `.node-version`), or a compatible patched Node 24.22.1+, and start the backend on port 3000 first.

```bash
npm ci
npm exec -- vp dev
```

Open [localhost:5173](http://localhost:5173). For a separate API host, copy [.env.example](.env.example) to `.env` and set `VITE_API_BASE` before building.

## Production build

```bash
npm exec -- vp run build
npm exec -- vp preview
```

Publish `dist/` as a static site with HTTPS and rewrite application routes to `/index.html` (Render: `/*` → `/index.html`). Set `VITE_API_BASE` to the backend origin before building and allow the frontend origin in the backend's `CORS_ORIGINS`. Never put secrets in `VITE_*` variables. Deploy the matching backend first and check its migration logs and health endpoint. The backend handles migrations during production Render builds on `main`. `vp preview` is for local preview, not production hosting.
