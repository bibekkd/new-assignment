# DECISIONS.md

This document explains the data/sync model, the conflict-resolution strategy,
why two devices always end up identical, how idempotency is enforced end-to-end
(client → backend → n8n), and one tradeoff I made.

---

## 1. Data & sync model: an event-sourced operation log

The system is **event-sourced**. The single source of truth is an append-only
log of immutable **operations** (`Op`). State (tasks, progress, sessions,
streak, coins, today-total) is **never stored directly** — it is a pure fold
(reducer) over the ordered op log. The same reducer (`@alcovia/core`) runs on
both the device and the server.

Op types: `task.upsert`, `task.delete`, `session.start`, `session.finish`,
`session.fail`. Every op carries:

- `opId` — a stable client-generated UUID. **The idempotency key.**
- `hlc` — a Hybrid Logical Clock timestamp `(wall, counter, node)`.
- `node` — the device id; `studentId` — the single hardcoded account.

**Offline-first.** A user action appends an op to a durable local log
(namespaced `localStorage`) and immediately re-folds local state — zero network
needed. The op sits in the log until sync.

**Sync** is delta-based. A device calls `POST /sync` with its ops and a `since`
cursor (the server log index it has already consumed). The server appends any
ops whose `opId` it hasn't seen, then returns ops with index `> since`. The
device merges those into its own log. Both sides fold the same reducer.

> Why an op log instead of syncing state? State sync forces you to merge two
> *snapshots* and guess intent. An op log preserves intent ("set t1 = Done"),
> and merging is just set-union of ops + a deterministic ordering. That makes
> convergence provable rather than hopeful.

---

## 2. Why a Hybrid Logical Clock, not wall-clock "last write wins"

Device clocks disagree. A plain wall-clock LWW lets a device with a fast clock
win every conflict, and gives no deterministic tie-break when two timestamps are
equal — so two devices can disagree on the winner.

An **HLC** packs `(wall, counter, node)` into one comparable value:

- `wall` — physical time (best effort, may be skewed).
- `counter` — a logical counter bumped when wall doesn't advance, so causally
  later events on the same device always sort later.
- `node` — a stable device id; the **final deterministic tie-break**.

Two HLCs compare lexicographically. The comparison is **total and
deterministic**: given the same two ops, *every* device computes the *same*
winner. When a device receives a remote op it advances its clock past that op's
HLC (`HLCClock.receive`), so any op it creates afterward sorts *after* what it
has observed — this preserves causality across devices.

---

## 3. Conflict resolution (deliberate)

| Conflict | Resolution | Why |
|---|---|---|
| Same task's status edited on both devices (phone → Done, laptop → In progress) | **LWW by HLC** | Deterministic single winner; both devices independently pick the same one. Status is a small scalar where "the latest intent wins" is the sensible, predictable rule. |
| Task edited on one device, deleted on the other | **Delete wins (soft tombstone)** | A delete sets a sticky `deleted` flag. The reducer never lets an `upsert` resurrect a tombstoned task, *even if the edit has a larger HLC*. Deletion is a stronger intent than an edit, and "edits silently undeleting things" is the surprising behavior we avoid. |
| Same sync message arrives twice, or out of order | **Idempotent + order-independent** | The reducer **dedupes by `opId`** and **sorts all ops by HLC before folding**. Duplicate delivery → no-op. Out-of-order delivery → same sorted sequence → same state. |

These rules live in one place: `packages/core/src/reducer.ts`.

---

## 4. Why two devices ALWAYS end up identical

Convergence reduces to three facts about the reducer:

1. **Same input set.** Sync is monotonic set-union of ops keyed by `opId`. After
   both devices sync, they hold the *same set* of ops (the server's log).
2. **Same order.** The reducer sorts that set by the HLC total order before
   folding — a deterministic function of the ops alone, independent of arrival
   order or timing.
3. **Same fold.** The reducer is a pure function. Same ordered ops → same state.

`state = fold(sort(dedupe(ops)))`. Two devices with the same op set therefore
compute byte-identical state. No lost edits (every op is preserved), no
duplicates (`opId` dedupe), no double rewards (see §5). This is the CRDT-style
guarantee — implemented by hand, not via an off-the-shelf sync product.

---

## 5. Idempotency in the backend

Two layers, both keyed on stable ids, never on wall-clock:

- **Ingest idempotency (`opId`).** The server keeps a `seenOpIds` set and only
  appends ops it has never seen. Re-pushing the whole local log (which the client
  does every sync, for simplicity) is therefore safe and cheap.

- **Reward idempotency (computed from a set, not incremented).** Coins, streak,
  and today-total are **derived from the set of successful sessions**, never
  incremented in place:
  - `coins = 50 × |successful sessions|`
  - `todayFocusMinutes = Σ target minutes of successes finished today`
  - `streak = consecutive days (ending today/yesterday) with ≥1 success`

  A session is identified by a stable `sessionId` minted on-device at start. A
  `session.finish` op is idempotent: replaying it, or receiving it from both
  devices, doesn't change the *set* of successes — so rewards can't be
  double-counted. Success is also "sticky": a late `session.fail` can't revoke a
  rewarded session.

- **Fire-once webhook ledger.** The server keeps a `firedSessionIds` set. After
  each sync it computes the current successful-session set and fires the webhook
  only for sessionIds **not yet in the ledger**, then records them. A session
  that syncs from both devices, or is replayed, is already in the ledger the
  second time → fired exactly once.

---

## 6. Idempotency in the n8n workflow

The spec requires n8n to be **independently** exactly-once — even if the backend
were to fire twice (e.g. an outbox retry), the notification must go out once.

The workflow (`n8n-workflow.json`):

`Webhook → Dedupe on sessionId → If new → Send notification → Respond`

The **Dedupe** node uses n8n's persistent `$getWorkflowStaticData('global')` as a
**seen-set keyed on `sessionId` / `idempotencyKey`** (carried in the webhook body
and the `idempotency-key` header). On first sight of a session it records the key
and routes to *Send notification*; on any replay it short-circuits to a
"skipped (duplicate)" response and sends nothing. **Dedupe is on the stable
session id, not wall-clock time** — exactly as required.

So even with backend retries, both-device replays, or a manual re-POST, the mock
sink (or WhatsApp) receives **exactly one** message per successful session.

---

## 7. One tradeoff I made

**The client re-pushes its entire local op log on every sync, instead of tracking
exactly which ops the server has already acked.**

- *Why:* it makes the client dramatically simpler and provably correct — there's
  no per-op ack bookkeeping to get wrong, and the server's `opId` dedupe makes
  re-pushing a harmless no-op. For a take-home that values a *clean, deliberate,
  obviously-correct* design over cleverness, this is the right call.
- *Cost:* sync payload grows with history (O(total ops) per push, not O(new
  ops)). Fine for this scope; it would not scale to months of usage.
- *What I'd do next:* track a per-device "last acked op index" and push only ops
  after it (the server already supports delta *pull* via the `since` cursor; this
  just adds delta *push*). Listed under "efficient sync" in the README extensions.

---

## 8. Where it could still break (honesty)

- **Webhook transport failure after marking fired.** If the server marks a
  session fired but the HTTP POST to n8n fails, we get *at-most-once* on that
  transport hop. Production fix: a persistent outbox that retries keyed on
  `sessionId` — still idempotent at n8n, so retries are safe. Noted in code.
- **localStorage is per-origin.** Two tabs of the same origin share storage; we
  namespace by `?client=A/B`, which is enough to demo two devices but isn't true
  device isolation. Real devices (or separate browser profiles) remove this caveat.
- **Streak across timezones / clock jumps.** Day bucketing uses local epoch-day;
  a device with a badly wrong clock could mis-bucket "today". HLC fixes ordering,
  not the human notion of "today" — a server-authoritative day would harden this.
