import type { HLC } from "./hlc";

/**
 * The operation log is the single source of truth. Every mutation in the system
 * is an immutable `Op`. State is a pure fold (reducer) over the ordered op log.
 * Sync = exchanging ops. Convergence = same ops + deterministic order => same state.
 */

export type OpType =
  | "task.upsert" // create or edit a task (status / title)
  | "task.delete" // soft-delete a task (tombstone)
  | "session.start" // a focus session was started
  | "session.finish" // a focus session reached full duration (success)
  | "session.fail"; // a focus session was abandoned

export interface BaseOp {
  /** Stable, client-generated UUID. Idempotency key: applying twice is a no-op. */
  opId: string;
  /** Total-order + causality timestamp. */
  hlc: HLC;
  /** Device that produced this op. */
  node: string;
  /** Single hardcoded account (no login, per spec). */
  studentId: string;
  type: OpType;
}

export type TaskStatus = "not_started" | "in_progress" | "done";

export interface TaskUpsertOp extends BaseOp {
  type: "task.upsert";
  taskId: string;
  subjectId: string;
  chapterId: string;
  title: string;
  status: TaskStatus;
}

export interface TaskDeleteOp extends BaseOp {
  type: "task.delete";
  taskId: string;
}

/** Focus session ops are keyed on a stable sessionId minted at start time. */
export interface SessionStartOp extends BaseOp {
  type: "session.start";
  sessionId: string;
  targetMinutes: number;
  /** Local epoch ms when started — used only to bucket into "today". */
  startedAt: number;
}

export interface SessionFinishOp extends BaseOp {
  type: "session.finish";
  sessionId: string;
  targetMinutes: number;
  /** Local epoch ms at completion — used to bucket minutes into "today". */
  finishedAt: number;
}

export interface SessionFailOp extends BaseOp {
  type: "session.fail";
  sessionId: string;
  reason: "give_up" | "app_switch";
}

export type Op =
  | TaskUpsertOp
  | TaskDeleteOp
  | SessionStartOp
  | SessionFinishOp
  | SessionFailOp;

// ---- Derived (folded) state -------------------------------------------------

export interface TaskState {
  taskId: string;
  subjectId: string;
  chapterId: string;
  title: string;
  status: TaskStatus;
  deleted: boolean; // soft tombstone
  /** HLC of the winning upsert — used for LWW comparisons during the fold. */
  lastHLC: HLC;
}

export interface ChapterProgress {
  chapterId: string;
  total: number;
  completed: number;
  percent: number; // 0..100
}

export interface SubjectProgress {
  subjectId: string;
  percent: number; // rollup of its chapters
  chapters: ChapterProgress[];
}

export type SessionOutcome = "running" | "success" | "failed";

export interface SessionState {
  sessionId: string;
  targetMinutes: number;
  outcome: SessionOutcome;
  failReason?: "give_up" | "app_switch";
  startedAt?: number;
  finishedAt?: number;
}

export interface RewardState {
  streak: number; // consecutive successful-focus days
  coins: number;
  todayFocusMinutes: number; // minutes counted toward *today*
}

export interface DerivedState {
  tasks: Record<string, TaskState>;
  subjects: SubjectProgress[];
  sessions: Record<string, SessionState>;
  rewards: RewardState;
}

// ---- Sync wire types --------------------------------------------------------

export interface SyncRequest {
  studentId: string;
  node: string;
  /** Ops this device produced that the server may not have yet. */
  ops: Op[];
  /** Server log index this device has already consumed (delta-sync cursor). */
  since: number;
}

export interface SyncResponse {
  /** Ops the server has that the device hasn't seen (index > since), in log order. */
  ops: Op[];
  /** New cursor the device should send next time. */
  cursor: number;
}
