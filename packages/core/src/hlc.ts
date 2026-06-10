/**
 * Hybrid Logical Clock (HLC).
 *
 * Why HLC instead of wall-clock "last write wins"?
 * Device clocks disagree. A naive wall-clock timestamp lets a device with a
 * fast clock always win, and gives no deterministic tie-break. An HLC packs
 * three things into one comparable value:
 *
 *   - `wall`    : the device's physical time (best effort, may be skewed)
 *   - `counter` : a logical counter that increments when wall doesn't advance
 *   - `node`    : a stable per-device id, used as the final deterministic tie-break
 *
 * Two HLCs are compared lexicographically: (wall, counter, node). Because the
 * comparison is total and deterministic, every device that holds the same set
 * of ops computes the *same* ordering — which is the whole reason two devices
 * converge. HLCs also respect causality: when you receive a remote op, you
 * advance your clock past it, so any op you create afterward sorts *after* it.
 */

export interface HLC {
  wall: number; // ms since epoch (physical time, best effort)
  counter: number; // logical tie-break within the same wall ms
  node: string; // stable device id — final deterministic tie-break
}

/** Monotonic source of "now". Injected so tests are deterministic. */
export type Now = () => number;

export function hlcToString(h: HLC): string {
  // Zero-padded so lexical string sort === numeric sort. Useful as a sort key.
  return `${h.wall.toString().padStart(15, "0")}:${h.counter
    .toString()
    .padStart(6, "0")}:${h.node}`;
}

export function compareHLC(a: HLC, b: HLC): number {
  if (a.wall !== b.wall) return a.wall < b.wall ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  if (a.node !== b.node) return a.node < b.node ? -1 : 1;
  return 0;
}

/**
 * A small clock object each device owns. `local()` stamps a new local event;
 * `receive()` folds in a remote HLC so locally-created ops afterward sort after
 * everything we've already observed (causality).
 */
export class HLCClock {
  private last: HLC;

  constructor(private node: string, private now: Now = () => Date.now()) {
    this.last = { wall: 0, counter: 0, node };
  }

  local(): HLC {
    const wall = this.now();
    if (wall > this.last.wall) {
      this.last = { wall, counter: 0, node: this.node };
    } else {
      // Physical clock didn't advance (or went backwards) — bump logical counter.
      this.last = {
        wall: this.last.wall,
        counter: this.last.counter + 1,
        node: this.node,
      };
    }
    return { ...this.last };
  }

  receive(remote: HLC): HLC {
    const wall = this.now();
    const maxWall = Math.max(wall, this.last.wall, remote.wall);
    let counter: number;
    if (maxWall === this.last.wall && maxWall === remote.wall) {
      counter = Math.max(this.last.counter, remote.counter) + 1;
    } else if (maxWall === this.last.wall) {
      counter = this.last.counter + 1;
    } else if (maxWall === remote.wall) {
      counter = remote.counter + 1;
    } else {
      counter = 0;
    }
    this.last = { wall: maxWall, counter, node: this.node };
    return { ...this.last };
  }
}
