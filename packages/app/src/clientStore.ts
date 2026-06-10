import {
  HLCClock,
  dedupeOps,
  reduce,
  uuid,
  type DerivedState,
  type Op,
  type SyncResponse,
  type TaskStatus,
} from "@alcovia/core";
import { storage } from "./storage";

/**
 * The on-device store. Offline-first:
 *   - Every action appends an Op to a durable local log (localStorage),
 *     namespaced per client so two browser windows behave like two devices.
 *   - State is folded from the local log with the SAME reducer the server uses,
 *     so the UI updates instantly with no network.
 *   - Sync pushes un-acked ops and merges pulled ops into the local log.
 *
 * Because the reducer is deterministic and ordered by HLC, the local fold and
 * the server fold of the same op set are identical — that's the convergence.
 */

const STUDENT_ID = "student-1";

interface Persisted {
  node: string;
  log: Op[];
  /** Server delta cursor we've consumed. */
  cursor: number;
}

export class ClientStore {
  readonly node: string;
  private key: string;
  private log: Op[] = [];
  private cursor = 0;
  private clock: HLCClock;
  private listeners = new Set<() => void>();

  constructor(clientName: string, private serverUrl: string) {
    this.key = `alcovia:${clientName}`;
    const loaded = this.load(clientName);
    this.node = loaded.node;
    this.log = loaded.log;
    this.cursor = loaded.cursor;
    this.clock = new HLCClock(this.node);
    // Advance our clock past anything already in the log (causality on reload).
    for (const op of this.log) this.clock.receive(op.hlc);
  }

  private load(clientName: string): Persisted {
    try {
      const raw = storage.getItem(this.key);
      if (raw) return JSON.parse(raw) as Persisted;
    } catch {
      /* ignore */
    }
    // Fresh device: stable node id derived from the client name.
    return { node: `${clientName}-${uuid().slice(0, 8)}`, log: [], cursor: 0 };
  }

  private persist() {
    const p: Persisted = { node: this.node, log: this.log, cursor: this.cursor };
    storage.setItem(this.key, JSON.stringify(p));
    for (const l of this.listeners) l();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  state(): DerivedState {
    return reduce(this.log, { now: Date.now() });
  }

  pendingCount(): number {
    // Ops we've created locally that the server may not have acked. We treat the
    // whole local log as the source; the server dedupes by opId, so re-pushing
    // is safe. For the panel we approximate "pending" as ops produced by us.
    return this.log.filter((o) => o.node === this.node).length;
  }

  get logSize(): number {
    return this.log.length;
  }

  // ---- local mutations (append op, fold instantly) ----

  private append(op: Op) {
    this.log = dedupeOps([...this.log, op]);
    this.persist();
  }

  upsertTask(
    taskId: string,
    subjectId: string,
    chapterId: string,
    title: string,
    status: TaskStatus
  ) {
    this.append({
      opId: uuid(),
      hlc: this.clock.local(),
      node: this.node,
      studentId: STUDENT_ID,
      type: "task.upsert",
      taskId,
      subjectId,
      chapterId,
      title,
      status,
    });
  }

  deleteTask(taskId: string) {
    this.append({
      opId: uuid(),
      hlc: this.clock.local(),
      node: this.node,
      studentId: STUDENT_ID,
      type: "task.delete",
      taskId,
    });
  }

  startSession(sessionId: string, targetMinutes: number) {
    this.append({
      opId: uuid(),
      hlc: this.clock.local(),
      node: this.node,
      studentId: STUDENT_ID,
      type: "session.start",
      sessionId,
      targetMinutes,
      startedAt: Date.now(),
    });
  }

  finishSession(sessionId: string, targetMinutes: number) {
    this.append({
      opId: uuid(),
      hlc: this.clock.local(),
      node: this.node,
      studentId: STUDENT_ID,
      type: "session.finish",
      sessionId,
      targetMinutes,
      finishedAt: Date.now(),
    });
  }

  failSession(sessionId: string, reason: "give_up" | "app_switch") {
    this.append({
      opId: uuid(),
      hlc: this.clock.local(),
      node: this.node,
      studentId: STUDENT_ID,
      type: "session.fail",
      sessionId,
      reason,
    });
  }

  // ---- sync ----

  /**
   * Push our ops + pull deltas. Idempotent and order-independent: we always send
   * our full local log (server dedupes by opId), and merge whatever comes back.
   * Returns a short summary for the dev-panel log.
   */
  async sync(): Promise<{ pushed: number; pulled: number }> {
    const myOps = this.log; // server dedupes; cheap for a take-home
    const res = await fetch(`${this.serverUrl}/sync`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        studentId: STUDENT_ID,
        node: this.node,
        ops: myOps,
        since: this.cursor,
      }),
    });
    if (!res.ok) throw new Error(`sync failed: ${res.status}`);
    const data = (await res.json()) as SyncResponse;

    const before = this.log.length;
    const merged = dedupeOps([...this.log, ...data.ops]);
    // Advance HLC past anything new we just learned about.
    for (const op of data.ops) this.clock.receive(op.hlc);
    this.log = merged;
    this.cursor = data.cursor;
    this.persist();

    return { pushed: myOps.length, pulled: this.log.length - before };
  }

  reset() {
    this.log = [];
    this.cursor = 0;
    this.persist();
  }
}
