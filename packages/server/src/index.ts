import express from "express";
import cors from "cors";
import type { Op, SyncRequest, SyncResponse } from "@alcovia/core";
import { Store } from "./store";

const PORT = Number(process.env.PORT ?? 4000);
// Where to fire the success webhook. Default = n8n local webhook.
const WEBHOOK_URL =
  process.env.WEBHOOK_URL ?? "http://localhost:5678/webhook/focus-success";

const store = new Store();
const app = express();
app.use(cors());
app.use(express.json({ limit: "5mb" }));

// In-memory log of notifications the *mock sink* received, so the dev panel can
// prove "fired exactly once" without depending on n8n being up.
const sinkLog: { sessionId: string; payload: unknown; at: number }[] = [];

/**
 * Fire the success webhook exactly once per newly-confirmed successful session.
 * The fire-once gate lives in the Store (firedSessionIds ledger), so this is
 * safe to call after every sync — replays simply produce nothing to fire.
 */
async function fireSuccessWebhooks() {
  const toFire = store.takeUnfiredSuccesses();
  for (const { sessionId, state } of toFire) {
    const payload = {
      // The stable idempotency key carried all the way to n8n.
      idempotencyKey: sessionId,
      sessionId,
      studentId: "student-1",
      streak: state.rewards.streak,
      coins: state.rewards.coins,
      coinsEarned: 50,
      todayFocusMinutes: state.rewards.todayFocusMinutes,
      message: `Streak now ${state.rewards.streak} days, +50 coins.`,
    };
    try {
      await fetch(WEBHOOK_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": sessionId,
        },
        body: JSON.stringify(payload),
      });
      console.log(`[webhook] fired once for session ${sessionId} -> ${WEBHOOK_URL}`);
    } catch (e) {
      console.warn(`[webhook] failed to reach ${WEBHOOK_URL}:`, (e as Error).message);
      // Note: failure here means we already marked it fired. For a take-home we
      // accept at-most-once on transport failure; production would use an outbox
      // with retry keyed on sessionId (still idempotent at n8n). Noted in README.
    }
  }
}

/** Sync endpoint: push ops + pull deltas since the device's cursor. */
app.post("/sync", async (req, res) => {
  const body = req.body as SyncRequest;
  const incoming: Op[] = Array.isArray(body.ops) ? body.ops : [];
  const appended = store.ingest(incoming);
  if (appended.length > 0) {
    console.log(`[sync] node=${body.node} appended ${appended.length} op(s)`);
  }
  // Fire webhooks for any sessions that just became confirmed successes.
  await fireSuccessWebhooks();

  const { ops, cursor } = store.opsSince(body.since ?? 0);
  const response: SyncResponse = { ops, cursor };
  res.json(response);
});

/** Full derived state for a client to render / verify. */
app.get("/state", (_req, res) => {
  res.json({ state: store.state(), cursor: store.cursor });
});

/** Mock notification sink — n8n (or the server) can POST here; it just logs. */
app.post("/mock-sink", (req, res) => {
  const sessionId = req.body?.sessionId ?? req.body?.idempotencyKey ?? "unknown";
  sinkLog.push({ sessionId, payload: req.body, at: Date.now() });
  console.log(
    `[mock-sink] notification #${sinkLog.length} for session ${sessionId}: ${req.body?.message ?? ""}`
  );
  res.json({ ok: true, totalReceived: sinkLog.length });
});

/** Let the dev panel read what the sink received (proves fired-exactly-once). */
app.get("/mock-sink/log", (_req, res) => {
  res.json({ notifications: sinkLog });
});

/** Dev helper: reset all state (server log + ledgers + sink). */
app.post("/dev/reset", (_req, res) => {
  store.reset();
  sinkLog.length = 0;
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`Alcovia sync server on http://localhost:${PORT}`);
  console.log(`  webhook target: ${WEBHOOK_URL}`);
});
