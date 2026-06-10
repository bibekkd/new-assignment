import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { uuid, type DerivedState, type TaskStatus } from "@alcovia/core";
import { ClientStore } from "./src/clientStore";
import { SEED_TASKS } from "./src/seed";

const SERVER_URL =
  (typeof process !== "undefined" && process.env?.EXPO_PUBLIC_SERVER_URL) ||
  "http://localhost:4000";

/** Read ?client=A / ?client=B from the URL so one machine = two "devices". */
function getClientName(): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    const p = new URLSearchParams(window.location.search).get("client");
    if (p) return p.toUpperCase();
  }
  return "A";
}

const STATUS_ORDER: TaskStatus[] = ["not_started", "in_progress", "done"];
const STATUS_LABEL: Record<TaskStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  done: "Done",
};

/** Per-status badge color so task status is readable at a glance on dark bg. */
function statusBadgeStyle(status: TaskStatus) {
  switch (status) {
    case "done":
      return { backgroundColor: "#1f9d55" };
    case "in_progress":
      return { backgroundColor: "#d97706" };
    default:
      return { backgroundColor: "#475569" };
  }
}

export default function App() {
  const clientName = useMemo(getClientName, []);
  const storeRef = useRef<ClientStore | null>(null);
  if (!storeRef.current) storeRef.current = new ClientStore(clientName, SERVER_URL);
  const store = storeRef.current;

  const [, force] = useState(0);
  const rerender = () => force((n) => n + 1);
  useEffect(() => store.subscribe(rerender), [store]);

  const [online, setOnline] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [autoTimer, setAutoTimer] = useState<ReturnType<typeof setInterval> | null>(null);

  const log = (s: string) =>
    setLogLines((ls) => [`${time()} ${s}`, ...ls].slice(0, 40));

  // Seed tasks once (idempotent: re-seeding the same ids is a no-op upsert).
  useEffect(() => {
    if (store.logSize === 0) {
      for (const t of SEED_TASKS)
        store.upsertTask(t.taskId, t.subjectId, t.chapterId, t.title, t.status);
      log(`seeded ${SEED_TASKS.length} tasks`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const state = store.state();

  async function doSync(reason: string) {
    if (!online) {
      log(`offline — sync skipped (${reason})`);
      return;
    }
    try {
      const r = await store.sync();
      log(`synced (${reason}): pushed ${r.pushed}, pulled ${r.pulled} new`);
    } catch (e) {
      log(`sync error: ${(e as Error).message}`);
    }
  }

  // Auto-sync every 3s while online (like a real reconnect background loop).
  useEffect(() => {
    if (online) {
      doSync("reconnect");
      const t = setInterval(() => doSync("auto"), 3000);
      setAutoTimer(t);
      return () => clearInterval(t);
    } else if (autoTimer) {
      clearInterval(autoTimer);
      setAutoTimer(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  return (
    <ScrollView style={styles.page} contentContainerStyle={{ padding: 16 }}>
      <Header clientName={clientName} node={store.node} />
      <DevPanel
        online={online}
        setOnline={setOnline}
        onSyncNow={() => doSync("manual")}
        pending={store.pendingCount()}
        logLines={logLines}
        onReset={() => {
          store.reset();
          for (const t of SEED_TASKS)
            store.upsertTask(t.taskId, t.subjectId, t.chapterId, t.title, t.status);
          log("local store reset + re-seeded");
        }}
        serverUrl={SERVER_URL}
      />
      <FocusSessions store={store} log={log} online={online} onAfter={() => doSync("session")} />
      <Syllabus store={store} state={state} log={log} onAfter={() => doSync("task")} />
      <RewardsView state={state} />
    </ScrollView>
  );
}

function Header({ clientName, node }: { clientName: string; node: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.h1}>Alcovia — Client {clientName}</Text>
      <Text style={styles.dim}>device node: {node}</Text>
      <Text style={styles.dim}>
        Open ?client=A and ?client=B in two windows (or profiles) to simulate two devices.
      </Text>
    </View>
  );
}

function DevPanel(props: {
  online: boolean;
  setOnline: (v: boolean) => void;
  onSyncNow: () => void;
  pending: number;
  logLines: string[];
  onReset: () => void;
  serverUrl: string;
}) {
  return (
    <Card title="Dev panel">
      <View style={styles.row}>
        <Pressable
          style={[styles.btn, props.online ? styles.btnGreen : styles.btnRed]}
          onPress={() => props.setOnline(!props.online)}
        >
          <Text style={styles.btnText}>{props.online ? "ONLINE" : "OFFLINE"} (tap to toggle)</Text>
        </Pressable>
        <Pressable style={[styles.btn, styles.btnBlue]} onPress={props.onSyncNow}>
          <Text style={styles.btnText}>Sync now</Text>
        </Pressable>
        <Pressable style={[styles.btn, styles.btnGray]} onPress={props.onReset}>
          <Text style={styles.btnText}>Reset this device</Text>
        </Pressable>
      </View>
      <Text style={styles.dim}>local ops produced by this device: {props.pending}</Text>
      <Text style={styles.dim}>server: {props.serverUrl}</Text>
      <View style={styles.logBox}>
        {props.logLines.length === 0 ? (
          <Text style={styles.dim}>activity log…</Text>
        ) : (
          props.logLines.map((l, i) => (
            <Text key={i} style={styles.logLine}>
              {l}
            </Text>
          ))
        )}
      </View>
    </Card>
  );
}

// ---- Feature A: Focus sessions ---------------------------------------------

const GRACE_MS = 5000; // app-switch grace period
const DURATIONS = [1, 25, 45]; // 1-min option for easy demos

function FocusSessions({
  store,
  log,
  online,
  onAfter,
}: {
  store: ClientStore;
  log: (s: string) => void;
  online: boolean;
  onAfter: () => void;
}) {
  const [target, setTarget] = useState(1);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hiddenSinceRef = useRef<number | null>(null);

  const running = sessionId !== null;

  function clearTick() {
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;
  }

  function start() {
    const id = uuid();
    store.startSession(id, target);
    setSessionId(id);
    setRemaining(target * 60);
    log(`focus started: ${target} min (session ${id.slice(0, 8)})`);
    clearTick();
    tickRef.current = setInterval(() => {
      setRemaining((r) => {
        if (r <= 1) {
          // success
          clearTick();
          store.finishSession(id, target);
          setSessionId(null);
          log(`focus SUCCESS (+50 coins) session ${id.slice(0, 8)}`);
          onAfter();
          return 0;
        }
        return r - 1;
      });
    }, 1000);
  }

  function giveUp() {
    if (!sessionId) return;
    clearTick();
    store.failSession(sessionId, "give_up");
    log(`focus FAILED (give_up) session ${sessionId.slice(0, 8)}`);
    setSessionId(null);
    setRemaining(0);
    onAfter();
  }

  // App-switch / background detection (web: visibilitychange).
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    function onVis() {
      if (!sessionId) return;
      if (document.hidden) {
        hiddenSinceRef.current = Date.now();
      } else if (hiddenSinceRef.current) {
        const away = Date.now() - hiddenSinceRef.current;
        hiddenSinceRef.current = null;
        if (away > GRACE_MS) {
          clearTick();
          store.failSession(sessionId, "app_switch");
          log(`focus FAILED (app_switch, away ${Math.round(away / 1000)}s)`);
          setSessionId(null);
          setRemaining(0);
          onAfter();
        }
      }
    }
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Card title="Feature A — Focus session">
      {!running ? (
        <View style={styles.focusBody}>
          <Text style={styles.dim}>Choose target, then Start. Works offline.</Text>
          <View style={styles.row}>
            {DURATIONS.map((d) => (
              <Pressable
                key={d}
                style={[styles.chip, target === d && styles.chipOn]}
                onPress={() => setTarget(d)}
              >
                <Text style={target === d ? styles.chipTextOn : styles.chipText}>{d} min</Text>
              </Pressable>
            ))}
          </View>
          <Pressable style={[styles.btn, styles.btnGreen, styles.focusAction]} onPress={start}>
            <Text style={styles.btnText}>Start focus</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.focusBody}>
          <Text style={styles.timer}>{fmt(remaining)}</Text>
          <Text style={styles.dim}>
            Leaving/backgrounding this tab &gt; {GRACE_MS / 1000}s fails the session.
          </Text>
          <Pressable style={[styles.btn, styles.btnRed, styles.focusAction]} onPress={giveUp}>
            <Text style={styles.btnText}>Give up</Text>
          </Pressable>
        </View>
      )}
      <Text style={styles.dim}>{online ? "online — will sync" : "offline — stored locally"}</Text>
    </Card>
  );
}

// ---- Feature B: Syllabus ----------------------------------------------------

function Syllabus({
  store,
  state,
  log,
  onAfter,
}: {
  store: ClientStore;
  state: DerivedState;
  log: (s: string) => void;
  onAfter: () => void;
}) {
  const tasks = Object.values(state.tasks).filter((t) => !t.deleted);

  function cycle(taskId: string) {
    const t = state.tasks[taskId];
    if (!t) return;
    const next = STATUS_ORDER[(STATUS_ORDER.indexOf(t.status) + 1) % STATUS_ORDER.length];
    store.upsertTask(t.taskId, t.subjectId, t.chapterId, t.title, next);
    log(`task ${t.title} -> ${STATUS_LABEL[next]}`);
    onAfter();
  }
  function del(taskId: string) {
    const t = state.tasks[taskId];
    if (!t) return;
    store.deleteTask(taskId);
    log(`task deleted: ${t.title}`);
    onAfter();
  }

  // group by subject -> chapter
  const grouped: Record<string, Record<string, typeof tasks>> = {};
  for (const t of tasks) {
    (grouped[t.subjectId] ??= {});
    (grouped[t.subjectId][t.chapterId] ??= []).push(t);
  }

  return (
    <Card title="Feature B — Syllabus progress">
      {state.subjects.map((subj) => (
        <View key={subj.subjectId} style={styles.subjBlock}>
          <Text style={styles.subjTitle}>
            {subj.subjectId} — {subj.percent}%
          </Text>
          {subj.chapters.map((ch) => (
            <View key={ch.chapterId} style={styles.chapBlock}>
              <Text style={styles.chapTitle}>
                {ch.chapterId}: {ch.completed}/{ch.total} ({ch.percent}%)
              </Text>
              {(grouped[subj.subjectId]?.[ch.chapterId] ?? []).map((t) => (
                <View key={t.taskId} style={styles.taskRow}>
                  <Pressable style={styles.taskMain} onPress={() => cycle(t.taskId)}>
                    <View style={[styles.statusBadge, statusBadgeStyle(t.status)]}>
                      <Text style={styles.statusBadgeText}>{STATUS_LABEL[t.status]}</Text>
                    </View>
                    <Text style={styles.taskTitle}>{t.title}</Text>
                  </Pressable>
                  <Pressable style={styles.delBtn} onPress={() => del(t.taskId)}>
                    <Text style={styles.delText}>delete</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ))}
        </View>
      ))}
      <Text style={styles.dim}>Tap a task to cycle status. Works offline.</Text>
    </Card>
  );
}

function RewardsView({ state }: { state: DerivedState }) {
  const r = state.rewards;
  const successCount = Object.values(state.sessions).filter((s) => s.outcome === "success").length;
  return (
    <Card title="Rewards (derived)">
      <Text style={styles.reward}>🔥 streak: {r.streak} day(s)</Text>
      <Text style={styles.reward}>🪙 coins: {r.coins}</Text>
      <Text style={styles.reward}>⏱️ today: {r.todayFocusMinutes} min</Text>
      <Text style={styles.dim}>successful sessions: {successCount}</Text>
    </Card>
  );
}

// ---- shared UI bits ---------------------------------------------------------

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {children}
    </View>
  );
}

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
function time() {
  const d = new Date();
  return `${d.getHours().toString().padStart(2, "0")}:${d
    .getMinutes()
    .toString()
    .padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#0f1420" },
  header: { marginBottom: 12 },
  h1: { color: "#fff", fontSize: 22, fontWeight: "700" },
  dim: { color: "#9aa4b2", fontSize: 12, marginTop: 4 },
  card: { backgroundColor: "#1a2233", borderRadius: 12, padding: 14, marginBottom: 14 },
  cardTitle: { color: "#e8edf5", fontSize: 16, fontWeight: "700", marginBottom: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  btn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8 },
  btnText: { color: "#fff", fontWeight: "600" },
  btnGreen: { backgroundColor: "#1f9d55" },
  btnRed: { backgroundColor: "#c0392b" },
  btnBlue: { backgroundColor: "#2563eb" },
  btnGray: { backgroundColor: "#374151" },
  focusBody: { gap: 14, paddingVertical: 4 },
  focusAction: { paddingVertical: 14, alignItems: "center" },
  chip: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 20, backgroundColor: "#2a3346" },
  chipOn: { backgroundColor: "#2563eb" },
  chipText: { color: "#cbd5e1" },
  chipTextOn: { color: "#fff", fontWeight: "700" },
  timer: {
    color: "#fff",
    fontSize: 56,
    fontWeight: "800",
    textAlign: "center",
    paddingVertical: 24,
    letterSpacing: 2,
  },
  logBox: { backgroundColor: "#0b0f18", borderRadius: 8, padding: 8, marginTop: 8, maxHeight: 180 },
  logLine: { color: "#7ee787", fontSize: 11, fontFamily: Platform.OS === "web" ? "monospace" : undefined },
  subjBlock: { marginBottom: 10 },
  subjTitle: { color: "#fbbf24", fontWeight: "700", fontSize: 15 },
  chapBlock: { marginLeft: 8, marginTop: 4 },
  chapTitle: { color: "#cbd5e1", fontSize: 13, marginBottom: 2 },
  taskRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: "#222c40", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 10, marginVertical: 3 },
  taskMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  taskTitle: { color: "#e8edf5", fontSize: 14, flexShrink: 1 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 },
  statusBadgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  delBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  delText: { color: "#f87171", fontSize: 12, fontWeight: "600" },
  reward: { color: "#e8edf5", fontSize: 16, marginVertical: 2 },
});
