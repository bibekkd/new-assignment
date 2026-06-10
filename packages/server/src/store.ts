import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dedupeOps, orderOps, reduce, successfulSessionIds } from "@alcovia/core";
import type { DerivedState, Op } from "@alcovia/core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_FILE = resolve(__dirname, "../../../data.json");

interface Persisted {
  /** Authoritative ordered op log (server assigns a sequence index = array pos). */
  log: Op[];
  /** Set of opIds already in the log — server-side idempotency for ingest. */
  seenOpIds: string[];
  /** Sessions whose success webhook has already fired — fire-once ledger. */
  firedSessionIds: string[];
}

/**
 * The server store. It is intentionally an *append-mostly* op log. Reads fold
 * the log into derived state on demand. This keeps the server's job simple and
 * makes idempotency obvious: ingest is "append if opId unseen".
 */
export class Store {
  private log: Op[] = [];
  private seenOpIds = new Set<string>();
  private firedSessionIds = new Set<string>();

  constructor() {
    this.load();
  }

  private load() {
    if (!existsSync(DATA_FILE)) return;
    try {
      const p: Persisted = JSON.parse(readFileSync(DATA_FILE, "utf8"));
      this.log = p.log ?? [];
      this.seenOpIds = new Set(p.seenOpIds ?? []);
      this.firedSessionIds = new Set(p.firedSessionIds ?? []);
    } catch {
      // Corrupt/empty file — start fresh.
    }
  }

  private save() {
    const p: Persisted = {
      log: this.log,
      seenOpIds: [...this.seenOpIds],
      firedSessionIds: [...this.firedSessionIds],
    };
    writeFileSync(DATA_FILE, JSON.stringify(p, null, 2));
  }

  /**
   * Ingest ops from a device. Server-side idempotency: only opIds we've never
   * seen are appended. Returns the ops that were *newly* appended (for logging).
   * The log stays sorted by HLC so the cursor/delta semantics are stable.
   */
  ingest(ops: Op[]): Op[] {
    const fresh = dedupeOps(ops).filter((o) => !this.seenOpIds.has(o.opId));
    if (fresh.length === 0) return [];
    for (const op of fresh) this.seenOpIds.add(op.opId);
    this.log = orderOps([...this.log, ...fresh]);
    this.save();
    return fresh;
  }

  /** Delta sync: ops at log index strictly greater than `since`. */
  opsSince(since: number): { ops: Op[]; cursor: number } {
    const start = Math.max(0, since);
    return { ops: this.log.slice(start), cursor: this.log.length };
  }

  get cursor(): number {
    return this.log.length;
  }

  state(now: number = Date.now()): DerivedState {
    return reduce(this.log, { now });
  }

  /**
   * Returns sessionIds that are confirmed successes AND have not yet had their
   * webhook fired, then marks them fired. This is the fire-once gate: even if a
   * finish op arrives again from another device, the sessionId is already in
   * firedSessionIds, so it is never returned twice.
   */
  takeUnfiredSuccesses(now: number = Date.now()): { sessionId: string; state: DerivedState }[] {
    const state = this.state(now);
    const successes = successfulSessionIds(state);
    const toFire = successes.filter((id) => !this.firedSessionIds.has(id));
    if (toFire.length === 0) return [];
    for (const id of toFire) this.firedSessionIds.add(id);
    this.save();
    return toFire.map((sessionId) => ({ sessionId, state }));
  }

  /** Test/dev helper: wipe everything. */
  reset() {
    this.log = [];
    this.seenOpIds = new Set();
    this.firedSessionIds = new Set();
    this.save();
  }
}
