# Alcovia — Offline-First Focus Sessions + Syllabus Progress

An offline-first version of two Alcovia features — **focus sessions** and
**syllabus progress** — with a backend that keeps multiple devices in sync and
an **n8n** automation that fires a notification **exactly once** per successful
focus session.

The sync/merge logic is hand-written (no Replicache/PowerSync/Firebase/Yjs).
It is an **event-sourced operation log** ordered by a **Hybrid Logical Clock**,
with idempotent rewards and an idempotent webhook → n8n pipeline.

> **Read [`DECISIONS.md`](./DECISIONS.md)** for the data/sync model, conflict
> strategy, the convergence argument, and end-to-end idempotency. The build plan
> is in [`planning.md`](./planning.md).

---

## Architecture

```
packages/core     shared TS: HLC, op types, the deterministic reducer
                  (op log -> tasks/progress/sessions/streak/coins/today-total)
packages/server   Express: /sync (delta), op-log (data.json), idempotent rewards,
                  fire-once webhook ledger, mock notification sink
packages/app      Expo (React Native, web): offline-first client + dev panel,
                  reuses packages/core's reducer locally
n8n-workflow.json the exported, idempotent n8n workflow
```

Both the device and the server fold the **same reducer** over the **same op
set**, ordered by the **same HLC** — that is why two devices always converge.

---

## Prerequisites

- Node 18+ (developed on Node 23). `npm`. No global installs needed.

## Install

```bash
npm install          # installs all workspaces
```

## 1. Run the convergence / idempotency tests (no servers needed)

The fastest way to see the core guarantees. Proves: conflicting edits converge,
edit-vs-delete → delete, duplicate/out-of-order ops are no-ops, a session counts
exactly once across replays + both devices, totals are correct, rollups work.

```bash
npm run test:core
```

## 2. Run the backend

```bash
npm run server       # http://localhost:4000
```

By default it fires the success webhook to `http://localhost:5678/webhook/focus-success`
(n8n). To skip n8n and fire straight at the built-in mock sink:

```bash
WEBHOOK_URL=http://localhost:4000/mock-sink npm run server
```

Endpoints: `POST /sync`, `GET /state`, `POST /mock-sink`, `GET /mock-sink/log`,
`POST /dev/reset`.

## 3. Run the app (two "devices")

```bash
npm run app          # Expo web on http://localhost:8081
```

Open **two windows** (separate browser profiles/incognito recommended, since
`localStorage` is per-origin):

- Device A → `http://localhost:8081/?client=A`
- Device B → `http://localhost:8081/?client=B`

Each `?client=` namespace is its own durable store, so they behave like two real
devices. The **dev panel** in each gives you: an **Online/Offline** toggle, a
**Sync now** button, a live view of that device's state (tasks, progress,
streak, coins, today total), the pending-op count, and an activity log. While
**online**, a device auto-syncs every 3s.

## 4. Run + import the n8n workflow

Start n8n (self-hosted; first run downloads packages):

```bash
npx n8n start        # http://localhost:5678 ; create the local owner account
```

Import the workflow — either:

- **UI:** open `http://localhost:5678` → *Workflows* → *Import from File* →
  select `n8n-workflow.json` → **Activate** (top-right toggle). **OR**
- **CLI:**
  ```bash
  npx n8n import:workflow --input=./n8n-workflow.json
  # then activate it in the UI, or restart n8n after publishing
  ```

The webhook is then live at `http://localhost:5678/webhook/focus-success`. The
workflow forwards notifications to the server's mock sink
(`http://localhost:4000/mock-sink`); view them at `GET /mock-sink/log` or in the
server console. (To send to a real WhatsApp sandbox instead, point the
"Send notification" HTTP node at your AiSensy/Twilio/Meta endpoint — the dedupe
logic is unchanged.)

---

## Demonstrating the scenarios (the dev panel)

1. **Offline focus session on each device.** Take A and B **offline**. On A,
   start a **1-min** focus session and let it complete (✅ success). Do the same
   on B. Each shows +50 coins / streak / today-minutes locally, no network.
2. **Conflicting task edit.** Still offline: on A set a task → **Done**; on B set
   the *same* task → **In progress**. Different states on each device.
3. **Edit vs delete.** Offline: **delete** a task on A; **edit** the same task on B.
4. **Reconnect.** Toggle both **Online**. They auto-sync. Watch both converge to
   **identical** on-screen state: the HLC winner for the status conflict, the
   deleted task gone on both, coins/streak/today **counted once** (e.g. two
   sessions → 100 coins, sum of minutes).
5. **n8n fires once.** Even though each successful session syncs from one device
   and may be replayed, the server console shows `[webhook] fired once for
   session …` per *distinct* session, and `GET /mock-sink/log` shows exactly one
   notification per session.

---

## Conflict cases handled

- **Same task status changed on both devices** → Last-Write-Wins by HLC
  (deterministic; both devices pick the same winner).
- **Task edited on one device, deleted on the other** → delete wins (sticky
  tombstone; a later edit can't resurrect it).
- **Same sync message twice / out of order** → idempotent (`opId` dedupe) and
  order-independent (ops sorted by HLC before folding).
- **Reward double-count** → rewards computed from the *set* of successful
  sessions; replays don't change the set.
- **Notification double-fire** → fire-once ledger in the backend **and** a
  `sessionId` seen-set in n8n.

## What's verified in this repo

- `npm run test:core` → 8 passing convergence/idempotency assertions.
- Manual e2e: a session pushed 3× (replay + both devices) → mock sink receives
  exactly **one** notification per distinct session, routed through the real n8n
  workflow; hitting the n8n webhook twice with the same `sessionId` returns
  `fired:false` the second time.

---

## What I left out / would do next

- **Efficient (delta) push.** The client currently re-pushes its whole op log
  each sync (server dedupes by `opId`, so it's correct but O(history)). Next:
  track a per-device "last acked index" and push only newer ops. *(tradeoff in
  DECISIONS.md §7)*
- **Durable webhook outbox with retry** keyed on `sessionId` (today: at-most-once
  if the POST to n8n fails after marking fired — DECISIONS.md §8).
- **SQLite/IndexedDB** on device instead of `localStorage`; real device isolation.
- **Run on a real phone** via Expo Go (the app is plain Expo; web is the demo target).
- **3+ devices**, **property/fuzz test** of random offline edit sequences,
  **mid-sync resume**, and **surfacing non-obvious merges** to the user.
- **Two-way loop** (reply "done/snooze" → n8n → backend → reconciles like any edit).

## Reasonable choices I made (unspecified in the brief)

- Coins per successful session: **50**. App-switch grace: **5s**. Durations
  offered: **1 / 25 / 45 min** (1-min for quick demos).
- Streak = consecutive days with ≥1 successful session (counts up to yesterday so
  a fresh day doesn't reset it before the first session).
- Single hardcoded `studentId = "student-1"` (no login, per brief).
