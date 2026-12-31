// Smart hide (Settings → General, Windows, off by default). Rust
// (src-tauri/src/smart_hide.rs) sends "smart-hide" when another app goes full
// screen on the island's display or a browser comes to the front there, and
// again when that ends — from Windows' own events, never a timer. While it
// holds, the island folds to its invisible wake strip: work events stay
// quiet, alerts (approvals, questions, finished tasks) still open it, and the
// pointer at the top of the screen still brings it back.

import { Bridge, onEvent } from "../core/bridge";
import { State } from "../core/state";

class SmartHideController {
  /** Rust's word: fold away now. */
  private hiding = false;
  private listeners = new Set<() => void>();
  private started = false;

  start() {
    if (this.started) return;
    this.started = true;
    void onEvent<boolean>("smart-hide", (on) => this.set(on === true));
    void Bridge.smartHideStatus().then((on) => this.set(on === true));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The island folds away now (switched on, and a full-screen app or a browser in front). */
  get active(): boolean {
    return State.settings.smartHide === true && this.hiding;
  }

  private set(on: boolean) {
    if (on === this.hiding) return;
    this.hiding = on;
    for (const l of this.listeners) l();
  }
}

export const SmartHide = new SmartHideController();
