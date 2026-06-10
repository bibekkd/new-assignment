# Planning — Alcovia Offline-First Take-Home

This document breaks the assignment into **3 build steps**. Each step is self-contained, runnable, and verifiable before moving to the next. We build bottom-up: the sync engine + backend first (the hard part), then the offline-first client + dev panel, then the n8n automation layer that ties it together.

---

## Architectural decisions (locked before building)

These are the load-bearing choices. The "why" lives in `DECISIONS.md`; here is the short version so the build stays coherent.

- **Stack**: TypeScript everywhere. Backend = Express. Client = Expo (React Native) running on web. Automation = n8n (self-hosted via `npx n8n`). Storage = JSON file on server, `localStorage` (namespaced per client) on web.
- **Sync model = event-sourced operation log (CRDT-flavored), not state sync.** Each device appends immutable **operations** to a local outbox. Ops carry a **Hybrid Logical Clock (HLC)** timestamp + a stable **client-generated UUID (`opId`)**. The server keeps the authoritative ordered log. Sync = "push my new ops, pull ops I haven't seen" (delta sync via a per-device cursor / Lamport high-water mark).
- **Why HLC, not wall-clock LWW?** Device clocks disagree. HLC = (physical time, logical counter, nodeId). It gives a **total order** that respects causality and breaks ties deterministically with `nodeId`, so both devices independently compute the *same* winner. That is why two devices always converge: same op set + same deterministic ordering function = same state. Convergence does not depend on *when* ops arrive or in what order.
- **Conflict resolution**:
  - Task status: **LWW by HLC** (deterministic). Document the deliberate choice.
  - Edit-vs-delete: **delete wins** but is a *soft tombstone* (so a late edit can't resurrect it, and the op is idempotent).
  - Duplicate / out-of-order ops: **idempotent by `opId`** — applying the same op twice is a no-op. Ordering is by HLC, so out-of-order delivery still folds to the same state.
- **Idempotent rewards**: A focus session is identified by a stable `sessionId` generated on-device at start. The server keeps a `processedSessions` set. Coins/streak/today-total are applied **exactly once** per `sessionId`, computed deterministically from the *set* of successful sessions (not incrementally), so replays are inherently safe.
- **Idempotent n8n**: The server fires the webhook only on the **first** transition of a session into `confirmed-success`, and stamps each webhook with the `sessionId` as an idempotency key. n8n dedupes on `sessionId` via a static-data seen-set node before sending the notification. Mock notification sink (HTTP endpoint that logs) by default; WhatsApp optional.

---

## Step 1 — Sync engine + Express backend (the hard part)

**Goal:** A correct, idempotent, convergent sync server + a shared TypeScript core library for ops/HLC/state-folding. No UI yet — proven by an automated convergence/idempotency test harness.

- `packages/core` — shared TS: HLC implementation, op types (`task.upsert`, `task.delete`, `session.start`, `session.finish`, `session.fail`), the deterministic **reducer** that folds an op log → state (tasks, subjects, progress rollups, streak, coins, today-total), and dedupe/ordering helpers.
- `packages/server` — Express app: `POST /sync` (push ops + pull deltas since cursor), `GET /state`, JSON-file persistence, the `processedSessions` ledger, and the **webhook fire-once** logic on session success.
- **Verification:** a Node test script that simulates two devices: diverge offline (conflicting task edits, edit-vs-delete, one focus session each, the *same* session replayed twice and arriving from both devices), then sync in both orders, and asserts: identical final state, coins/streak counted once, exactly one webhook fired. This is the proof the design converges before any pixels exist.

**Done when:** the convergence test passes deterministically, including replaying the whole sync twice.

---

## Step 2 — Offline-first Expo client + dev panel

**Goal:** Two independently-storable web clients that work fully offline and drive every scenario from a dev panel.

- `packages/app` — Expo (web) app reusing `packages/core` for the *same* reducer locally (offline-first: actions apply instantly to local state, append to a durable outbox in namespaced `localStorage`).
- **Feature A (Focus sessions):** start/run timer, success on full duration, fail on Give up or app-switch/background > 5s grace. Records ops offline.
- **Feature B (Syllabus):** subjects → chapters → tasks; status transitions; live chapter %/subject % rollups computed by the shared reducer.
- **Dev panel:** per-client Online/Offline toggle, "Sync now", a live view of that client's state (tasks, progress, streak, coins, today-total), pending-outbox count, and a log pane that shows sync round-trips and (relayed from server) the webhook firing. Storage namespace selectable so one browser = "two devices" (`?client=A` / `?client=B`).

**Done when:** I can take both clients offline, make the conflicting edits + a focus session each, reconnect, and watch both converge to identical on-screen state.

---

## Step 3 — n8n automation + final deliverables

**Goal:** The real, exported n8n workflow firing exactly once per successful session, plus all docs/video deliverables.

- **n8n workflow:** Webhook trigger ← server. Dedupe node keyed on `sessionId` (n8n static data seen-set) → if new, send notification (mock HTTP sink that logs the payload: "Streak now N days, +50 coins"; WhatsApp sandbox optional) → respond 200. Replays/duplicate fires short-circuit before sending. Exported as `n8n-workflow.json`.
- **Mock sink:** a tiny endpoint (added to the Express server or a 5-line standalone) that logs received notifications so "fired exactly once" is visible end-to-end.
- **Docs:** `README.md` (how to run app/backend/n8n, conflict cases handled, what's left + next steps), `DECISIONS.md` (data/sync model, conflict strategy, why convergence holds, idempotency in backend *and* n8n, one tradeoff).
- **Video script:** checklist to record the 5-min demo (two clients, offline, conflicting task edit + a focus session each, reconnect, converge, n8n fires once).

**Done when:** importing `n8n-workflow.json` into a fresh n8n, running the full two-device scenario, shows convergence on both clients and exactly one logged notification — and all deliverable files exist.

---

## Out of scope / noted for "what I'd do next"
SQLite/IndexedDB instead of localStorage; real Expo Go on phone; 3+ device fuzz/property test; partial-sync resume; surfacing non-obvious merges to the user for manual resolution; two-way WhatsApp reply loop. Core first; these are listed in README as extensions.
