import { compareHLC } from "./hlc";
import type {
  DerivedState,
  Op,
  SessionState,
  SubjectProgress,
  TaskState,
} from "./types";

/**
 * Deterministic fold: an ordered op log -> derived state.
 *
 * The three properties this function guarantees:
 *
 *  1. CONVERGENCE. We first sort ALL ops by HLC (a total, deterministic order)
 *     before applying them. So no matter what order ops arrive in over the
 *     network, every device folds the *same* sequence and lands on the *same*
 *     state. Out-of-order delivery is therefore harmless.
 *
 *  2. IDEMPOTENCY. Ops are de-duplicated by `opId` before folding, and rewards
 *     are computed from the *set* of successful sessions (not by incrementing a
 *     counter). Applying the same op — or the same whole log — twice yields the
 *     identical result. Replays during sync cannot double-count.
 *
 *  3. DELIBERATE CONFLICT RESOLUTION:
 *     - task status conflict -> Last-Write-Wins by HLC (deterministic winner).
 *     - edit vs delete       -> delete wins (soft tombstone); a late edit with a
 *                               smaller HLC cannot resurrect a deleted task.
 *     - duplicate / reorder  -> handled by (1) and the opId dedupe in (2).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const COINS_PER_SESSION = 50;

function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** Sort by HLC, then by opId as an absolute final tie-break (defensive). */
export function orderOps(ops: Op[]): Op[] {
  return [...ops].sort((a, b) => {
    const c = compareHLC(a.hlc, b.hlc);
    return c !== 0 ? c : a.opId < b.opId ? -1 : a.opId > b.opId ? 1 : 0;
  });
}

/** Remove duplicate opIds, keeping the first occurrence. */
export function dedupeOps(ops: Op[]): Op[] {
  const seen = new Set<string>();
  const out: Op[] = [];
  for (const op of ops) {
    if (seen.has(op.opId)) continue;
    seen.add(op.opId);
    out.push(op);
  }
  return out;
}

export function emptyState(): DerivedState {
  return {
    tasks: {},
    subjects: [],
    sessions: {},
    rewards: { streak: 0, coins: 0, todayFocusMinutes: 0 },
  };
}

export interface ReduceOptions {
  /** "Now" used to decide which day is "today" for todayFocusMinutes. */
  now?: number;
}

export function reduce(ops: Op[], opts: ReduceOptions = {}): DerivedState {
  const now = opts.now ?? Date.now();
  const ordered = orderOps(dedupeOps(ops));

  const tasks: Record<string, TaskState> = {};
  const sessions: Record<string, SessionState> = {};

  for (const op of ordered) {
    switch (op.type) {
      case "task.upsert": {
        const existing = tasks[op.taskId];
        // delete wins: never resurrect a tombstoned task from an upsert.
        if (existing?.deleted) break;
        // LWW by HLC: only apply if this op is newer than what we have.
        if (existing && compareHLC(op.hlc, existing.lastHLC) <= 0) break;
        tasks[op.taskId] = {
          taskId: op.taskId,
          subjectId: op.subjectId,
          chapterId: op.chapterId,
          title: op.title,
          status: op.status,
          deleted: false,
          lastHLC: op.hlc,
        };
        break;
      }
      case "task.delete": {
        const existing = tasks[op.taskId];
        // A delete always wins over concurrent/earlier edits (tombstone).
        tasks[op.taskId] = existing
          ? { ...existing, deleted: true, lastHLC: op.hlc }
          : {
              taskId: op.taskId,
              subjectId: "",
              chapterId: "",
              title: "",
              status: "not_started",
              deleted: true,
              lastHLC: op.hlc,
            };
        break;
      }
      case "session.start": {
        const s = sessions[op.sessionId] ?? blankSession(op.sessionId, op.targetMinutes);
        s.targetMinutes = op.targetMinutes;
        s.startedAt = op.startedAt;
        if (s.outcome === "running") s.outcome = "running";
        sessions[op.sessionId] = s;
        break;
      }
      case "session.finish": {
        const s = sessions[op.sessionId] ?? blankSession(op.sessionId, op.targetMinutes);
        s.targetMinutes = op.targetMinutes;
        s.finishedAt = op.finishedAt;
        // A finish is terminal-success and overrides a fail only if... we make
        // success sticky: once any finish op exists for a session, it's a success.
        // (Idempotent: many finish ops => still one success.)
        s.outcome = "success";
        sessions[op.sessionId] = s;
        break;
      }
      case "session.fail": {
        const s = sessions[op.sessionId] ?? blankSession(op.sessionId, 0);
        // Don't let a fail override a success (success is sticky & rewarded once).
        if (s.outcome !== "success") {
          s.outcome = "failed";
          s.failReason = op.reason;
        }
        sessions[op.sessionId] = s;
        break;
      }
    }
  }

  return {
    tasks,
    subjects: rollupSubjects(tasks),
    sessions,
    rewards: computeRewards(sessions, now),
  };
}

function blankSession(sessionId: string, targetMinutes: number): SessionState {
  return { sessionId, targetMinutes, outcome: "running" };
}

/** chapter % = done tasks / total tasks; subject % = mean of its chapter %s. */
function rollupSubjects(tasks: Record<string, TaskState>): SubjectProgress[] {
  const live = Object.values(tasks).filter((t) => !t.deleted);
  const bySubject = new Map<string, Map<string, { total: number; done: number }>>();

  for (const t of live) {
    if (!bySubject.has(t.subjectId)) bySubject.set(t.subjectId, new Map());
    const chapters = bySubject.get(t.subjectId)!;
    if (!chapters.has(t.chapterId)) chapters.set(t.chapterId, { total: 0, done: 0 });
    const c = chapters.get(t.chapterId)!;
    c.total += 1;
    if (t.status === "done") c.done += 1;
  }

  const subjects: SubjectProgress[] = [];
  for (const [subjectId, chapters] of [...bySubject.entries()].sort()) {
    const chapterProgress = [...chapters.entries()]
      .sort()
      .map(([chapterId, { total, done }]) => ({
        chapterId,
        total,
        completed: done,
        percent: total === 0 ? 0 : Math.round((done / total) * 100),
      }));
    const percent =
      chapterProgress.length === 0
        ? 0
        : Math.round(
            chapterProgress.reduce((a, c) => a + c.percent, 0) /
              chapterProgress.length
          );
    subjects.push({ subjectId, percent, chapters: chapterProgress });
  }
  return subjects;
}

/**
 * Rewards are computed from the SET of successful sessions — never incremented.
 * This is what makes them idempotent end-to-end: replaying a finish op (during
 * sync, or from both devices) does not change the success set, so coins/streak
 * are unchanged. Each successful session counts exactly once.
 *
 *  - coins  = 50 * (number of successful sessions)
 *  - today  = sum of target minutes of successful sessions finished *today*
 *  - streak = number of consecutive days (ending today or yesterday) that have
 *             at least one successful session.
 */
export function computeRewards(
  sessions: Record<string, SessionState>,
  now: number
) {
  const successes = Object.values(sessions).filter((s) => s.outcome === "success");

  const coins = successes.length * COINS_PER_SESSION;

  const today = startOfDay(now);
  const todayFocusMinutes = successes
    .filter((s) => s.finishedAt !== undefined && startOfDay(s.finishedAt) === today)
    .reduce((sum, s) => sum + s.targetMinutes, 0);

  // Set of distinct days that had >=1 success.
  const successDays = new Set<number>();
  for (const s of successes) {
    if (s.finishedAt !== undefined) successDays.add(startOfDay(s.finishedAt));
  }

  // Walk back from today while each day is present. Allow the streak to "start"
  // at yesterday if there was no session yet today.
  let streak = 0;
  let cursor = today;
  if (!successDays.has(today)) cursor = today - DAY_MS; // grace: count up to yesterday
  while (successDays.has(cursor)) {
    streak += 1;
    cursor -= DAY_MS;
  }

  return { streak, coins, todayFocusMinutes };
}

/**
 * Which sessions are confirmed successes — used by the server to decide which
 * webhooks to fire. Returns the set of sessionIds, derived deterministically.
 */
export function successfulSessionIds(state: DerivedState): string[] {
  return Object.values(state.sessions)
    .filter((s) => s.outcome === "success")
    .map((s) => s.sessionId)
    .sort();
}
