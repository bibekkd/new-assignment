# 5-Minute Video Script / Checklist

Goal: show two devices diverge offline (incl. a focus session on each + a
conflicting task edit), reconnect, reconcile to identical state, and the n8n
notification firing **exactly once** even though the session syncs from both
devices. Then walk through *how* sync works and where it could break.

## Setup before recording (have these running)

```bash
npm run server                                   # terminal 1 (webhook -> n8n)
npx n8n start                                     # terminal 2 (import + activate n8n-workflow.json)
npm run app                                        # terminal 3 (Expo web :8081)
```
Open two browser profiles:
- **Device A**: http://localhost:8081/?client=A
- **Device B**: http://localhost:8081/?client=B
Keep terminal 1 (server log) visible — it prints `[webhook] fired once …` and
`[mock-sink] notification #N …`.

## Script (~5 min)

**0:00 — Intro (20s).** "Two features, offline-first, multi-device sync, plus an
n8n automation that fires exactly once. The sync is a hand-written op log ordered
by a Hybrid Logical Clock." Show both devices side by side, dev panels visible.

**0:20 — Go offline (15s).** Toggle **OFFLINE** on both A and B. Point out the
toggle + activity log.

**0:35 — Focus session on EACH device, offline (60s).**
- On A: pick **1 min**, **Start focus**, let it finish → log shows
  `focus SUCCESS (+50 coins)`, Rewards shows coins 50 / streak 1 / today 1.
- On B: same — start a 1-min session, let it complete. B shows its own +50.
- Emphasize: "No network. Each device recorded its session locally."

**1:35 — Conflicting task edit, offline (40s).**
- On A: tap a task (e.g. *Quadratic equations*) until **Done**.
- On B: tap the **same** task to **In progress**.
- "Same task, two different states, both offline. Device clocks could disagree."
- (Optional) On A **delete** another task; on B **edit** that same task.

**2:15 — Reconnect & reconcile (60s).**
- Toggle **ONLINE** on A, then B. They auto-sync every 3s (or hit **Sync now**).
- Watch both converge: the conflicting task lands on the **same** status on both
  (the HLC winner); the deleted task is gone on both; Rewards on both show
  **coins 100, today = sum of minutes, streak 1** — each session counted once.
- "Identical state on both. No lost edits, no duplicates, no double rewards."

**3:15 — n8n fires exactly once (45s).**
- Switch to terminal 1. Show `[webhook] fired once for session …` — one line per
  *distinct* session, even though session ops synced from a device and were
  replayed during the back-and-forth.
- Show `GET http://localhost:4000/mock-sink/log` (or the printed `[mock-sink]`
  lines): exactly one notification per session, `via: n8n`, message
  "Streak now N days, +50 coins."
- (Optional) `curl` the n8n webhook twice with the same `sessionId` → second
  returns `fired:false` (n8n's own dedupe).

**4:00 — How it works + where it breaks (60s).**
- "Every action is an immutable op with a stable `opId` and an HLC timestamp.
  Sync is set-union of ops; state is a deterministic fold ordered by HLC — same
  ops + same order = same state, so devices converge. Rewards are computed from
  the *set* of successful sessions, so replays can't double-count. The webhook
  fires once via a server-side ledger, and n8n dedupes again on `sessionId`."
- Where it could break (honesty): "If the POST to n8n fails *after* we mark a
  session fired, that hop is at-most-once — production wants a retrying outbox.
  And the client currently re-pushes its whole log; delta-push is the next step."

**5:00 — End.**
