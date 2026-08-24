import { MAX_FIELD_CHARS, type ScheduledInput } from '../lib/protocol';

// Scheduled inputs: at a chosen wall-clock time, type text into the pty as if
// at the keyboard, then press Enter. An ENTER_MARKER in the text presses Enter
// mid-way too, so one schedule can drive a multi-step prompt — submit a
// command, then answer what it opens. Owned by the session host — the one
// process whose lifetime is exactly the session's — so schedules survive hub
// restarts and link drops, need no link at all to fire, and die with the
// session.

// Bounds on what one session will hold. The delay cap keeps a unit mix-up
// (ms where hours were meant, say) from parking a schedule in the
// unreachable future.
export const MAX_SCHEDULES = 20;
export const MAX_SCHEDULE_DELAY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Due schedules are found by polling the wall clock, not by setTimeout:
// timers count monotonic time, which stands still while the system sleeps —
// a schedule due at 06:00 would fire hours late on a machine that slept
// through the night. The poll compares Date.now() and catches up on wake.
const TICK_MS = 1000;

// The fire sequence is spaced keystrokes, not one write. Enter goes a beat
// after the text: TUIs with paste detection (claude among them) treat text
// and CR arriving together as one pasted blob — the CR becomes a newline in
// the input box instead of submitting it. A separate CR after a human-scale
// pause reads as a keystroke everywhere; tmux automation sends text and
// Enter as two send-keys calls for the same reason. The same spacing
// separates the optional leading Esc from the text.
const KEY_DELAY_MS = 300;

// Press Enter mid-text: this two-character marker (a literal backslash-n —
// what a phone types into the single-line schedule field) fires an Enter right
// where it sits, spaced like every other key. `/model\n1` submits `/model`,
// then types `1` and submits it — driving a picker no lone trailing Enter
// could reach. A real newline is no use here: the field cannot hold one, and a
// paste-detecting composer (claude) reads it as a soft line break, not a
// submit. Every `\n` is taken as the marker, so scheduled text cannot carry a
// literal backslash-n — an accepted loss for this single-line field, where
// that is vanishingly rare.
export const ENTER_MARKER = '\\n';

// The keystrokes one schedule fires, in order — each written a keyDelayMs after
// the last (see tick), so every Enter lands spaced from its neighbours on both
// sides. A trailing Enter is always present; each ENTER_MARKER adds an earlier
// one, and `dbl` a second trailing one — the spacing lets it clear a disclaimer
// the first submit can raise (switching model warns about context size). An
// empty piece — a marker at an edge, or two in a row — contributes just its
// Enter.
export function fireKeys(sched: Pick<ScheduledInput, 'd' | 'esc' | 'dbl'>): string[] {
  const keys: string[] = sched.esc ? ['\x1b'] : [];
  for (const piece of sched.d.split(ENTER_MARKER)) {
    if (piece) keys.push(piece);
    keys.push('\r');
  }
  if (sched.dbl) keys.push('\r');
  return keys;
}

export class InputScheduler {
  private pending = new Map<string, ScheduledInput>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private firing = false;

  // write receives each keystroke of the fire sequence; onChange fires after
  // every mutation — an add, a cancel, or a schedule firing.
  constructor(private write: (data: string) => void,
              private onChange: () => void,
              private tickMs = TICK_MS,
              private keyDelayMs = KEY_DELAY_MS) {}

  // Soonest first — the order both the tick and the UI want.
  list(): ScheduledInput[] {
    return [...this.pending.values()].sort((a, b) => a.at - b.at);
  }

  // Fields arrive from a frame untyped; a rejected add is the caller's to
  // answer. esc asks for a leading Esc keystroke — it dismisses a modal
  // dialog the target app may have parked over its composer (Claude Code's
  // usage-limit menu, whose focused default the trailing Enter would
  // otherwise blindly confirm). Per schedule, not always: in a plain
  // readline shell a lone Esc opens a meta- sequence that would eat the
  // first typed character. dbl doubles the trailing Enter — the second clears
  // a disclaimer the first submit can raise (switching model warns about
  // context size); the UI ticks it by default.
  add(text: unknown, delayMs: unknown, esc?: unknown, dbl?: unknown): boolean {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_FIELD_CHARS) return false;
    if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)
      || delayMs <= 0 || delayMs > MAX_SCHEDULE_DELAY_MS) return false;
    if (this.pending.size >= MAX_SCHEDULES) return false;
    const sched: ScheduledInput = { id: crypto.randomUUID(), d: text, at: Date.now() + delayMs };
    if (esc === true) sched.esc = true;
    if (dbl === true) sched.dbl = true;
    this.pending.set(sched.id, sched);
    // JSON.stringify: the text comes from the phone via the hub — control
    // characters must not reach the log raw.
    console.log(`scheduled input ${JSON.stringify(text)} in ${Math.round(delayMs / 1000)}s`);
    this.arm();
    this.onChange();
    return true;
  }

  remove(id: unknown): void {
    if (typeof id !== 'string') return;
    const sched = this.pending.get(id);
    if (!sched) return;
    this.pending.delete(id);
    console.log(`scheduled input ${JSON.stringify(sched.d)} canceled`);
    this.arm();
    this.onChange();
  }

  // One fire at a time, however many are due: a second sequence begun between
  // another's keystrokes would garble both. A fire can outlast a tick now — an
  // ENTER_MARKER splits the text into several spaced submits — so a `firing`
  // guard serializes them, in place of the old "the whole sequence fits in one
  // tick" spacing. The keystrokes are chained, each written a keyDelayMs after
  // the previous one actually ran (not on a fixed offset from the start): a
  // stalled event loop then cannot bunch them into a burst that a paste
  // detector reads as one blob, which would defeat the spacing a CR needs to
  // submit. firing clears a keyDelay past the last write, spacing even the
  // final Enter from whatever fires next.
  private tick(): void {
    if (this.firing) return;
    const due = this.list()[0];
    if (!due || due.at > Date.now()) return;
    this.pending.delete(due.id);
    console.log(`scheduled input firing: ${JSON.stringify(due.d)}`
      + `${due.esc ? ' (Esc first)' : ''}${due.dbl ? ' (double Enter)' : ''}`);
    const keys = fireKeys(due);
    this.firing = true;
    let i = 0;
    const step = () => {
      this.write(keys[i]!);
      i += 1;
      setTimeout(i < keys.length ? step : () => { this.firing = false; }, this.keyDelayMs);
    };
    step();
    this.arm();
    this.onChange();
  }

  // The ticker runs only while something is pending; unref'd so it never
  // holds the process open on its own.
  private arm(): void {
    if (this.pending.size > 0 && !this.ticker) {
      this.ticker = setInterval(() => this.tick(), this.tickMs);
      this.ticker.unref?.();
    } else if (this.pending.size === 0 && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }
}
