import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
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

const THEME = {
  background: "#080C14",
  surface: "#111827",
  surfaceSec: "#1F2937",
  border: "rgba(255, 255, 255, 0.08)",
  primary: "#6366F1", // Indigo
  primaryLight: "#818CF8",
  success: "#10B981", // Emerald
  successBg: "rgba(16, 185, 129, 0.1)",
  warning: "#F59E0B", // Amber
  warningBg: "rgba(245, 158, 11, 0.1)",
  danger: "#EF4444", // Rose
  textPrimary: "#F9FAFB",
  textSecondary: "#9CA3AF",
  textMuted: "#6B7280",
  textGold: "#FBBF24",
};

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

  const { width } = useWindowDimensions();
  const isDesktop = width > 800;

  return (
    <SafeAreaView style={styles.appContainer}>
      <ScrollView style={styles.scrollPage} contentContainerStyle={styles.scrollContent}>
        <Header clientName={clientName} node={store.node} online={online} />

        {isDesktop ? (
          <View style={styles.dashboardGrid}>
            <View style={styles.dashboardLeft}>
              <FocusSessions store={store} log={log} online={online} onAfter={() => doSync("session")} />
              <RewardsView state={state} />
            </View>
            <View style={styles.dashboardRight}>
              <Syllabus store={store} state={state} log={log} onAfter={() => doSync("task")} />
            </View>
          </View>
        ) : (
          <View style={styles.dashboardMobile}>
            <FocusSessions store={store} log={log} online={online} onAfter={() => doSync("session")} />
            <RewardsView state={state} />
            <Syllabus store={store} state={state} log={log} onAfter={() => doSync("task")} />
          </View>
        )}
      </ScrollView>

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
    </SafeAreaView>
  );
}

function Header({ clientName, node, online }: { clientName: string; node: string; online: boolean }) {
  const [showGuide, setShowGuide] = useState(false);
  return (
    <View style={styles.headerContainer}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <Text style={styles.logoText}>Alcovia</Text>
          <View style={styles.clientBadge}>
            <Text style={styles.clientBadgeText}>Client {clientName}</Text>
          </View>
        </View>
        <View style={styles.headerRight}>
          <View style={[styles.statusDot, online ? styles.statusDotOnline : styles.statusDotOffline]} />
          <Text style={styles.statusText}>{online ? "ONLINE" : "OFFLINE"}</Text>
          <Pressable style={styles.guideToggle} onPress={() => setShowGuide(!showGuide)}>
            <Text style={styles.guideToggleText}>{showGuide ? "Hide Info" : "Simulator Info"}</Text>
          </Pressable>
        </View>
      </View>
      {showGuide && (
        <View style={styles.guideBox}>
          <Text style={styles.guideTitle}>💡 Multi-Device Simulator Guide</Text>
          <Text style={styles.guideText}>
            This app is offline-first. Open two separate browser profiles or windows with:
          </Text>
          <Text style={styles.guideCode}>
            • http://localhost:8081/?client=A{"\n"}
            • http://localhost:8081/?client=B
          </Text>
          <Text style={styles.guideText}>
            You can take devices offline, modify tasks, run focus sessions, and reconnect to see them automatically converge using Hybrid Logical Clocks.
          </Text>
          <Text style={styles.nodeText}>Device Node ID: {node}</Text>
        </View>
      )}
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
  const [isOpen, setIsOpen] = useState(false);

  if (!isOpen) {
    return (
      <View style={styles.collapsedDevBar}>
        <View style={styles.collapsedDevLeft}>
          <Text style={styles.collapsedTitle}>🛠️ Dev Panel</Text>
          <Text style={styles.collapsedSub}>
            {props.pending} local ops • {props.online ? "ONLINE" : "OFFLINE"}
          </Text>
        </View>
        <View style={styles.collapsedDevRight}>
          <Pressable style={styles.collapsedSyncBtn} onPress={props.onSyncNow}>
            <Text style={styles.collapsedSyncBtnText}>Sync Now</Text>
          </Pressable>
          <Pressable style={styles.collapsedExpandBtn} onPress={() => setIsOpen(true)}>
            <Text style={styles.collapsedExpandBtnText}>Expand</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.devCard}>
      <View style={styles.devCardHeader}>
        <Text style={styles.devCardTitle}>🛠️ Developer Console</Text>
        <Pressable style={styles.collapsedExpandBtn} onPress={() => setIsOpen(false)}>
          <Text style={styles.collapsedExpandBtnText}>Collapse</Text>
        </Pressable>
      </View>

      <View style={styles.devRow}>
        <Pressable
          style={[styles.devBtn, props.online ? styles.devBtnGreen : styles.devBtnRed]}
          onPress={() => props.setOnline(!props.online)}
        >
          <Text style={styles.devBtnText}>
            Network: {props.online ? "ONLINE 📶" : "OFFLINE 📴"}
          </Text>
        </Pressable>
        <Pressable style={[styles.devBtn, styles.devBtnBlue]} onPress={props.onSyncNow}>
          <Text style={styles.devBtnText}>Force Sync 🔄</Text>
        </Pressable>
        <Pressable style={[styles.devBtn, styles.devBtnGray]} onPress={props.onReset}>
          <Text style={styles.devBtnText}>Reset Local Storage ⚠️</Text>
        </Pressable>
      </View>

      <View style={styles.devMetaRow}>
        <Text style={styles.devMetaText}>
          Pending changes: <Text style={{ fontWeight: "bold", color: THEME.primaryLight }}>{props.pending}</Text>
        </Text>
        <Text style={styles.devMetaText}>
          Endpoint: <Text style={{ fontFamily: "monospace", fontSize: 11 }}>{props.serverUrl}</Text>
        </Text>
      </View>

      <Text style={styles.logTitle}>System Operations Log:</Text>
      <ScrollView style={styles.logBoxContainer} nestedScrollEnabled={true}>
        {props.logLines.length === 0 ? (
          <Text style={styles.logEmptyText}>No console events logged yet...</Text>
        ) : (
          props.logLines.map((l, i) => (
            <Text key={i} style={styles.logTextLine}>
              {l}
            </Text>
          ))
        )}
      </ScrollView>
    </View>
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
    <Card title="Focus Session" subtitle="Set a timer to block out distractions and build focus streak.">
      {!running ? (
        <View style={styles.focusBody}>
          <View style={styles.chipRow}>
            {DURATIONS.map((d) => (
              <Pressable
                key={d}
                style={[styles.durationChip, target === d && styles.durationChipActive]}
                onPress={() => setTarget(d)}
              >
                <Text style={target === d ? styles.durationChipTextActive : styles.durationChipText}>
                  {d} {d === 1 ? "min (Demo)" : "min"}
                </Text>
              </Pressable>
            ))}
          </View>
          <Pressable style={styles.startBtn} onPress={start}>
            <Text style={styles.startBtnText}>Start Focus Session</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.focusBody}>
          <View style={styles.timerWrapper}>
            <View style={styles.timerCircle}>
              <Text style={styles.timerText}>{fmt(remaining)}</Text>
              <Text style={styles.timerSub}>remaining</Text>
            </View>
          </View>

          <View style={styles.warningAlert}>
            <Text style={styles.warningAlertTitle}>⚠️ App Switch Shield Active</Text>
            <Text style={styles.warningAlertText}>
              Leaving or backgrounding this browser tab for more than {GRACE_MS / 1000} seconds will fail this session.
            </Text>
          </View>

          <Pressable style={styles.giveUpBtn} onPress={giveUp}>
            <Text style={styles.giveUpBtnText}>Give Up</Text>
          </Pressable>
        </View>
      )}
      <View style={styles.syncStatusFooter}>
        <View style={[styles.indicatorDot, online ? styles.indicatorDotOnline : styles.indicatorDotOffline]} />
        <Text style={styles.syncFooterText}>
          {online ? "Synced and saving online" : "Offline mode — saving locally"}
        </Text>
      </View>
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

  function taskBorderColorStyle(status: TaskStatus) {
    switch (status) {
      case "done":
        return { borderLeftColor: THEME.success };
      case "in_progress":
        return { borderLeftColor: THEME.warning };
      default:
        return { borderLeftColor: THEME.textMuted };
    }
  }

  function taskLabelColorStyle(status: TaskStatus) {
    switch (status) {
      case "done":
        return { color: THEME.success };
      case "in_progress":
        return { color: THEME.warning };
      default:
        return { color: THEME.textMuted };
    }
  }

  return (
    <Card title="Syllabus Progress" subtitle="Track and manage your subjects, chapters, and topics.">
      {state.subjects.length === 0 ? (
        <Text style={styles.emptyText}>No subjects available. Reset the device to seed.</Text>
      ) : (
        state.subjects.map((subj) => (
          <View key={subj.subjectId} style={styles.subjectContainer}>
            <View style={styles.subjectHeader}>
              <Text style={styles.subjectTitle}>{subj.subjectId}</Text>
              <Text style={styles.subjectPercent}>{subj.percent}% Completed</Text>
            </View>
            {/* Subject progress bar */}
            <View style={styles.progressBarBg}>
              <View style={[styles.progressBarFill, { width: `${subj.percent}%` }]} />
            </View>

            {subj.chapters.map((ch) => (
              <View key={ch.chapterId} style={styles.chapterContainer}>
                <View style={styles.chapterHeader}>
                  <Text style={styles.chapterTitle}>{ch.chapterId}</Text>
                  <Text style={styles.chapterStats}>
                    {ch.completed}/{ch.total} tasks ({ch.percent}%)
                  </Text>
                </View>
                {/* Chapter progress bar */}
                <View style={styles.subProgressBarBg}>
                  <View style={[styles.subProgressBarFill, { width: `${ch.percent}%` }]} />
                </View>

                <View style={styles.taskList}>
                  {(grouped[subj.subjectId]?.[ch.chapterId] ?? []).map((t) => (
                    <View key={t.taskId} style={[styles.taskItem, taskBorderColorStyle(t.status)]}>
                      <Pressable style={styles.taskClickable} onPress={() => cycle(t.taskId)}>
                        {/* Custom status checkbox */}
                        <View style={styles.taskStatusIndicator}>
                          {t.status === "done" && (
                            <View style={styles.statusIndicatorDone}>
                              <Text style={styles.checkMarkText}>✓</Text>
                            </View>
                          )}
                          {t.status === "in_progress" && (
                            <View style={styles.statusIndicatorProgress}>
                              <View style={styles.statusIndicatorProgressDot} />
                            </View>
                          )}
                          {t.status === "not_started" && (
                            <View style={styles.statusIndicatorNotStarted} />
                          )}
                        </View>

                        <View style={styles.taskTextWrapper}>
                          <Text style={[styles.taskTitleText, t.status === "done" && styles.taskTitleDone]}>
                            {t.title}
                          </Text>
                          <Text style={[styles.taskStatusLabelText, taskLabelColorStyle(t.status)]}>
                            {STATUS_LABEL[t.status]}
                          </Text>
                        </View>
                      </Pressable>

                      <Pressable style={styles.deleteTaskBtn} onPress={() => del(t.taskId)}>
                        <Text style={styles.deleteTaskIcon}>🗑️</Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              </View>
            ))}
          </View>
        ))
      )}
      <Text style={styles.hintText}>
        💡 Click on a task row to cycle status. Changes persist offline.
      </Text>
    </Card>
  );
}

function RewardsView({ state }: { state: DerivedState }) {
  const r = state.rewards;
  return (
    <View style={styles.statsContainer}>
      <View style={styles.statCard}>
        <Text style={styles.statEmoji}>🔥</Text>
        <Text style={styles.statValue}>{r.streak}</Text>
        <Text style={styles.statLabel}>Day Streak</Text>
      </View>
      <View style={styles.statCard}>
        <Text style={styles.statEmoji}>🪙</Text>
        <Text style={styles.statValue}>{r.coins}</Text>
        <Text style={styles.statLabel}>Coins</Text>
      </View>
      <View style={styles.statCard}>
        <Text style={styles.statEmoji}>⏱️</Text>
        <Text style={styles.statValue}>{r.todayFocusMinutes}m</Text>
        <Text style={styles.statLabel}>Focus Today</Text>
      </View>
    </View>
  );
}

// ---- shared UI bits ---------------------------------------------------------

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {subtitle && <Text style={styles.cardSubtitle}>{subtitle}</Text>}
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
  appContainer: {
    flex: 1,
    backgroundColor: THEME.background,
  },
  scrollPage: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingTop: Platform.OS === "web" ? 35 : 12, // Clears dynamic island/notch on Web mobile
    paddingBottom: 140, // Safe padding for collapsed/expanded bottom dev console
  },

  // Header styles
  headerContainer: {
    marginBottom: 20,
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  logoText: {
    fontSize: 24,
    fontWeight: "800",
    color: THEME.textPrimary,
    letterSpacing: 0.5,
  },
  clientBadge: {
    backgroundColor: THEME.primary,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  clientBadgeText: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "700",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  statusDotOnline: {
    backgroundColor: THEME.success,
  },
  statusDotOffline: {
    backgroundColor: THEME.danger,
  },
  statusText: {
    color: THEME.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    marginRight: 6,
  },
  guideToggle: {
    backgroundColor: THEME.surfaceSec,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  guideToggleText: {
    color: THEME.textPrimary,
    fontSize: 12,
    fontWeight: "600",
  },
  guideBox: {
    marginTop: 14,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    gap: 8,
  },
  guideTitle: {
    color: THEME.textGold,
    fontWeight: "700",
    fontSize: 14,
  },
  guideText: {
    color: THEME.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  guideCode: {
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
    color: THEME.primaryLight,
    backgroundColor: THEME.surfaceSec,
    padding: 8,
    borderRadius: 6,
    fontSize: 12,
    lineHeight: 18,
  },
  nodeText: {
    color: THEME.textMuted,
    fontSize: 11,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
  },

  // Layout Grid
  dashboardGrid: {
    flexDirection: "row",
    gap: 20,
  },
  dashboardLeft: {
    flex: 1.1,
    gap: 20,
  },
  dashboardRight: {
    flex: 1.5,
  },
  dashboardMobile: {
    flexDirection: "column",
    gap: 20,
  },

  // Base Card Styles
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: THEME.textPrimary,
    marginBottom: 4,
  },
  cardSubtitle: {
    fontSize: 13,
    color: THEME.textSecondary,
    marginBottom: 16,
  },

  // Focus Session Styles
  focusBody: {
    alignItems: "center",
    gap: 16,
  },
  chipRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
    marginVertical: 10,
    width: "100%",
  },
  durationChip: {
    flex: 1,
    maxWidth: 120,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: THEME.surfaceSec,
    alignItems: "center",
    borderWidth: 1,
    borderColor: THEME.border,
  },
  durationChipActive: {
    backgroundColor: THEME.primary,
    borderColor: THEME.primaryLight,
  },
  durationChipText: {
    color: THEME.textSecondary,
    fontSize: 13,
    fontWeight: "600",
  },
  durationChipTextActive: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "700",
  },
  startBtn: {
    width: "100%",
    backgroundColor: THEME.success,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  startBtnText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "700",
  },
  timerWrapper: {
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 10,
  },
  timerCircle: {
    width: 180,
    height: 180,
    borderRadius: 90,
    borderWidth: 4,
    borderColor: THEME.primary,
    backgroundColor: THEME.surfaceSec,
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: {
    fontSize: 40,
    fontWeight: "800",
    color: THEME.textPrimary,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
    letterSpacing: 2,
  },
  timerSub: {
    fontSize: 11,
    color: THEME.textSecondary,
    textTransform: "uppercase",
    marginTop: 2,
    letterSpacing: 1,
  },
  warningAlert: {
    width: "100%",
    backgroundColor: THEME.warningBg,
    borderRadius: 12,
    padding: 14,
    borderLeftWidth: 4,
    borderLeftColor: THEME.warning,
  },
  warningAlertTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: THEME.textGold,
    marginBottom: 4,
  },
  warningAlertText: {
    fontSize: 12,
    color: THEME.textSecondary,
    lineHeight: 16,
  },
  giveUpBtn: {
    width: "100%",
    backgroundColor: THEME.danger,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  giveUpBtnText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "700",
  },
  syncStatusFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 16,
    gap: 8,
  },
  indicatorDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  indicatorDotOnline: {
    backgroundColor: THEME.success,
  },
  indicatorDotOffline: {
    backgroundColor: THEME.textMuted,
  },
  syncFooterText: {
    fontSize: 12,
    color: THEME.textSecondary,
  },

  // Syllabus / Progress Styles
  emptyText: {
    color: THEME.textSecondary,
    fontSize: 14,
    textAlign: "center",
    marginVertical: 20,
  },
  subjectContainer: {
    marginBottom: 20,
    backgroundColor: THEME.surfaceSec,
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  subjectHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  subjectTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: THEME.textGold,
  },
  subjectPercent: {
    fontSize: 13,
    fontWeight: "700",
    color: THEME.textPrimary,
  },
  progressBarBg: {
    height: 8,
    backgroundColor: "rgba(255, 255, 255, 0.05)",
    borderRadius: 4,
    overflow: "hidden",
    marginBottom: 16,
  },
  progressBarFill: {
    height: "100%",
    backgroundColor: THEME.primary,
    borderRadius: 4,
  },
  chapterContainer: {
    backgroundColor: "rgba(0, 0, 0, 0.15)",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  chapterHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
    flexWrap: "wrap",
    gap: 6,
  },
  chapterTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: THEME.textPrimary,
  },
  chapterStats: {
    fontSize: 11,
    color: THEME.textSecondary,
  },
  subProgressBarBg: {
    height: 5,
    backgroundColor: "rgba(255, 255, 255, 0.03)",
    borderRadius: 3,
    overflow: "hidden",
    marginBottom: 10,
  },
  subProgressBarFill: {
    height: "100%",
    backgroundColor: THEME.primaryLight,
    borderRadius: 3,
  },
  taskList: {
    gap: 8,
  },
  taskItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: THEME.surface,
    borderLeftWidth: 4,
    borderRadius: 8,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  taskClickable: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  taskStatusIndicator: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  statusIndicatorNotStarted: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: THEME.textMuted,
  },
  statusIndicatorProgress: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: THEME.warning,
    alignItems: "center",
    justifyContent: "center",
  },
  statusIndicatorProgressDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: THEME.warning,
  },
  statusIndicatorDone: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: THEME.success,
    alignItems: "center",
    justifyContent: "center",
  },
  checkMarkText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "900",
    lineHeight: 14,
  },
  taskTextWrapper: {
    flex: 1,
    gap: 2,
  },
  taskTitleText: {
    color: THEME.textPrimary,
    fontSize: 13,
    fontWeight: "600",
  },
  taskTitleDone: {
    color: THEME.textMuted,
    textDecorationLine: "line-through",
  },
  taskStatusLabelText: {
    fontSize: 10,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  deleteTaskBtn: {
    padding: 8,
    borderRadius: 6,
  },
  deleteTaskIcon: {
    fontSize: 14,
    opacity: 0.8,
  },
  hintText: {
    color: THEME.textMuted,
    fontSize: 11,
    textAlign: "center",
    marginTop: 10,
  },

  // Rewards/Stats Styles
  statsContainer: {
    flexDirection: "row",
    gap: 10,
    width: "100%",
  },
  statCard: {
    flex: 1,
    backgroundColor: THEME.surface,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: THEME.border,
  },
  statEmoji: {
    fontSize: 20,
    marginBottom: 4,
  },
  statValue: {
    fontSize: 22,
    fontWeight: "800",
    color: THEME.textPrimary,
  },
  statLabel: {
    fontSize: 11,
    color: THEME.textSecondary,
    marginTop: 2,
    textAlign: "center",
  },

  // Floating Dev Panel Styles (collapsible drawer at the bottom)
  collapsedDevBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    paddingTop: 12,
    paddingBottom: Platform.OS === "web" ? 24 : 12, // Extra padding for Web home swipe indicator
    paddingHorizontal: 20,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    elevation: 10,
  },
  collapsedDevLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  collapsedTitle: {
    color: THEME.textPrimary,
    fontSize: 13,
    fontWeight: "700",
  },
  collapsedSub: {
    color: THEME.textSecondary,
    fontSize: 12,
  },
  collapsedDevRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  collapsedSyncBtn: {
    backgroundColor: THEME.primary,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  collapsedSyncBtnText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "700",
  },
  collapsedExpandBtn: {
    backgroundColor: THEME.surfaceSec,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  collapsedExpandBtnText: {
    color: THEME.textPrimary,
    fontSize: 11,
    fontWeight: "600",
  },

  devCard: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    padding: 16,
    paddingBottom: Platform.OS === "web" ? 28 : 16, // Safe bottom padding for Web home swipe indicator
    height: Platform.OS === "web" ? 340 : 320,
    elevation: 20,
    gap: 12,
  },
  devCardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  devCardTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: THEME.textPrimary,
  },
  devRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  devBtn: {
    flex: 1,
    minWidth: 100,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  devBtnText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "700",
  },
  devBtnGreen: {
    backgroundColor: THEME.success,
  },
  devBtnRed: {
    backgroundColor: THEME.danger,
  },
  devBtnBlue: {
    backgroundColor: THEME.primary,
  },
  devBtnGray: {
    backgroundColor: THEME.surfaceSec,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  devMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    backgroundColor: "rgba(0, 0, 0, 0.2)",
    padding: 8,
    borderRadius: 6,
  },
  devMetaText: {
    color: THEME.textSecondary,
    fontSize: 11,
  },
  logTitle: {
    color: THEME.textPrimary,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 4,
  },
  logBoxContainer: {
    flex: 1,
    backgroundColor: "#060A12",
    borderRadius: 8,
    padding: 8,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.03)",
  },
  logEmptyText: {
    color: THEME.textMuted,
    fontSize: 11,
    fontStyle: "italic",
    textAlign: "center",
    marginTop: 20,
  },
  logTextLine: {
    color: "#4ADE80", // bright green terminal text
    fontSize: 10,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
    lineHeight: 14,
    marginBottom: 2,
  },
});
