/**
 * Convergence + idempotency test harness.
 *
 * This proves the core claims of the design WITHOUT any UI or server running:
 *   1. Two devices that diverge offline converge to identical state on sync.
 *   2. Conflicting task edits resolve deterministically (LWW by HLC).
 *   3. Edit-vs-delete resolves to delete (tombstone), regardless of order.
 *   4. The same op applied twice / out of order is a no-op (idempotent).
 *   5. A focus session counts exactly once for coins + streak + today total,
 *      even when its ops are replayed and arrive from both devices.
 *   6. The "fire-once" success set is stable across replays.
 *
 * Run: `npm run test:core`
 */

import assert from "node:assert";
import {
  HLCClock,
  reduce,
  successfulSessionIds,
  uuid,
} from "../src/index";
import type { Op, TaskStatus } from "../src/index";

const STUDENT = "student-1";
let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

// A tiny simulated device: owns an HLC clock and produces ops.
class Device {
  clock: HLCClock;
  outbox: Op[] = [];
  constructor(public node: string, now: () => number) {
    this.clock = new HLCClock(node, now);
  }
  taskUpsert(taskId: string, subjectId: string, chapterId: string, title: string, status: TaskStatus): Op {
    const op: Op = {
      opId: uuid(), hlc: this.clock.local(), node: this.node, studentId: STUDENT,
      type: "task.upsert", taskId, subjectId, chapterId, title, status,
    };
    this.outbox.push(op);
    return op;
  }
  taskDelete(taskId: string): Op {
    const op: Op = {
      opId: uuid(), hlc: this.clock.local(), node: this.node, studentId: STUDENT,
      type: "task.delete", taskId,
    };
    this.outbox.push(op);
    return op;
  }
  sessionFinish(sessionId: string, targetMinutes: number, finishedAt: number): Op[] {
    const start: Op = {
      opId: uuid(), hlc: this.clock.local(), node: this.node, studentId: STUDENT,
      type: "session.start", sessionId, targetMinutes, startedAt: finishedAt - targetMinutes * 60000,
    };
    const finish: Op = {
      opId: uuid(), hlc: this.clock.local(), node: this.node, studentId: STUDENT,
      type: "session.finish", sessionId, targetMinutes, finishedAt,
    };
    this.outbox.push(start, finish);
    return [start, finish];
  }
}

// Fixed "now" so day-bucketing is deterministic.
const NOW = 1_700_000_000_000; // some fixed instant
const TODAY = Math.floor(NOW / 86_400_000) * 86_400_000;

// ---------------------------------------------------------------------------

test("conflicting task edits converge to the same deterministic winner", () => {
  // Phone clock runs slightly ahead of laptop; both edit the same task offline.
  let t = NOW;
  const phone = new Device("phone", () => t);
  const laptop = new Device("laptop", () => t - 5000); // laptop clock behind

  // Seed the task on both (same id) — done before they go offline.
  const seed = phone.taskUpsert("t1", "math", "ch1", "Quadratics", "not_started");
  laptop.outbox.push(seed); // both start from the seed

  // Diverge offline:
  t = NOW + 1000;
  phone.taskUpsert("t1", "math", "ch1", "Quadratics", "done");      // phone -> Done
  t = NOW + 2000;
  laptop.taskUpsert("t1", "math", "ch1", "Quadratics", "in_progress"); // laptop -> In progress

  const all = [...phone.outbox, ...laptop.outbox];

  // Fold in two different arrival orders -> must be identical.
  const a = reduce(all, { now: NOW });
  const b = reduce([...all].reverse(), { now: NOW });
  assert.deepStrictEqual(a.tasks["t1"].status, b.tasks["t1"].status);

  // Phone's edit has the larger wall (NOW+1000 vs laptop's NOW+2000-5000=NOW-3000),
  // so phone ("done") wins by HLC. Deterministic either way.
  assert.strictEqual(a.tasks["t1"].status, "done");
});

test("edit-vs-delete resolves to delete regardless of order", () => {
  let t = NOW;
  const phone = new Device("phone", () => t);
  const laptop = new Device("laptop", () => t);

  const seed = phone.taskUpsert("t2", "sci", "c1", "Cells", "not_started");
  laptop.outbox.push(seed);

  t = NOW + 1000;
  laptop.taskDelete("t2");            // laptop deletes
  t = NOW + 2000;
  phone.taskUpsert("t2", "sci", "c1", "Cells", "done"); // phone edits LATER

  const all = [...phone.outbox, ...laptop.outbox];
  const fwd = reduce(all, { now: NOW });
  const rev = reduce([...all].reverse(), { now: NOW });

  // Even though the edit has a larger HLC, delete is a sticky tombstone.
  assert.strictEqual(fwd.tasks["t2"].deleted, true);
  assert.strictEqual(rev.tasks["t2"].deleted, true);
  // And the deleted task does not count toward progress.
  assert.strictEqual(fwd.subjects.find((s) => s.subjectId === "sci"), undefined);
});

test("duplicate and out-of-order ops are idempotent (no-op)", () => {
  let t = NOW;
  const phone = new Device("phone", () => t);
  phone.taskUpsert("t3", "eng", "c1", "Essay", "done");
  const ops = phone.outbox;

  const once = reduce(ops, { now: NOW });
  // Apply everything 3x, shuffled.
  const thrice = reduce([...ops, ...ops, ...ops].reverse(), { now: NOW });
  assert.deepStrictEqual(once.tasks, thrice.tasks);
});

test("a focus session counts exactly once across replays + both devices", () => {
  let t = NOW;
  const phone = new Device("phone", () => t);
  // One successful 25-min session.
  const sessionOps = phone.sessionFinish("s1", 25, TODAY + 9 * 3_600_000);

  // Simulate: the same session's ops arrive from BOTH devices and get REPLAYED.
  const replayed = [
    ...sessionOps,
    ...sessionOps, // replay during sync
    ...sessionOps.map((o) => ({ ...o })), // "arrived from other device" (same opIds)
  ];

  const state = reduce(replayed, { now: NOW });
  assert.strictEqual(state.rewards.coins, 50, "coins counted once");
  assert.strictEqual(state.rewards.streak, 1, "streak bumped once");
  assert.strictEqual(state.rewards.todayFocusMinutes, 25, "today minutes once");
  assert.deepStrictEqual(successfulSessionIds(state), ["s1"], "one success");
});

test("two devices, one offline session each -> totals are correct after sync", () => {
  let t = NOW;
  const phone = new Device("phone", () => t);
  const laptop = new Device("laptop", () => t);

  phone.sessionFinish("p-sess", 30, TODAY + 8 * 3_600_000);   // phone: 30 min
  laptop.sessionFinish("l-sess", 45, TODAY + 10 * 3_600_000); // laptop: 45 min

  const merged = [...phone.outbox, ...laptop.outbox];
  const state = reduce(merged, { now: NOW });

  assert.strictEqual(state.rewards.coins, 100, "two sessions = 100 coins");
  assert.strictEqual(state.rewards.todayFocusMinutes, 75, "30 + 45 = 75");
  assert.strictEqual(state.rewards.streak, 1, "both today -> streak 1");
});

test("a failed session yields no reward and records the reason", () => {
  let t = NOW;
  const phone = new Device("phone", () => t);
  const fail: Op = {
    opId: uuid(), hlc: phone.clock.local(), node: "phone", studentId: STUDENT,
    type: "session.fail", sessionId: "f1", reason: "app_switch",
  };
  const state = reduce([fail], { now: NOW });
  assert.strictEqual(state.rewards.coins, 0);
  assert.strictEqual(state.sessions["f1"].outcome, "failed");
  assert.strictEqual(state.sessions["f1"].failReason, "app_switch");
});

test("success is sticky: a late fail op cannot revoke a rewarded session", () => {
  let t = NOW;
  const phone = new Device("phone", () => t);
  const ops = phone.sessionFinish("s2", 25, TODAY + 9 * 3_600_000);
  t = NOW + 10000;
  const lateFail: Op = {
    opId: uuid(), hlc: phone.clock.local(), node: "phone", studentId: STUDENT,
    type: "session.fail", sessionId: "s2", reason: "give_up",
  };
  const state = reduce([...ops, lateFail], { now: NOW });
  assert.strictEqual(state.sessions["s2"].outcome, "success");
  assert.strictEqual(state.rewards.coins, 50);
});

test("chapter % and subject % roll up correctly", () => {
  let t = NOW;
  const d = new Device("phone", () => t);
  d.taskUpsert("a", "math", "ch1", "T1", "done");
  d.taskUpsert("b", "math", "ch1", "T2", "not_started");
  d.taskUpsert("c", "math", "ch2", "T3", "done");
  const state = reduce(d.outbox, { now: NOW });
  const math = state.subjects.find((s) => s.subjectId === "math")!;
  const ch1 = math.chapters.find((c) => c.chapterId === "ch1")!;
  const ch2 = math.chapters.find((c) => c.chapterId === "ch2")!;
  assert.strictEqual(ch1.percent, 50); // 1/2
  assert.strictEqual(ch2.percent, 100); // 1/1
  assert.strictEqual(math.percent, 75); // mean(50,100)
});

console.log(`\nAll ${passed} convergence/idempotency tests passed.\n`);
