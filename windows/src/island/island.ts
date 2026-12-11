// The island: DOM shell, sizing animation, Mochi placement, mouse handling.
// Mirrors IslandRootView.swift + IslandWindowController.swift.

import { Tracked, Spring, clamp } from "../core/anim";
import { Bridge, IS_TAURI, onDragDrop, type DragDropPayload } from "../core/bridge";
import {
  CLOSED_BOT_D, CLOSED_H, closedContent, closedIsland, closedWidth, type ClosedContent,
} from "../core/closed";
import {
  EXPANDED_CORNER, EXPANDED_W, NOTCH_W, PANEL_H, PANEL_W,
  ROUNDED_CORNER, VIEW_LAYOUTS, botGlowOpacity, botPosition, chatPromptHeight,
  islandSize,
  QUESTION_PICKER_H,
  type BotEmoteName, type IslandMode, type IslandViewName,
} from "../core/layout";
import { Sound } from "../core/sound";
import { State, type AgentTask } from "../core/state";
import {
  type IslandEdge, type PlacedIsland, SIDE_COLUMN_W, isSideEdge, islandEdge, placeIsland, sideCardWidth, sideChatHeight, sideColumn, sideColumnHeight, standsUp,
} from "../core/position";
import { SPOTIFY_ID, Spotify, islandDances } from "../core/spotify";
import { YANDEX_MUSIC_ID, yandexIslandDances } from "../core/yandex-music";
import { BotEngine, hexToRGB } from "../mochi/engine";
import { Greeting } from "../mochi/greeting";
import { createMiniBot, pruneMiniBots, syncMiniBotStates, tickMiniBots } from "../mochi/minibots";
import { SeasonCache, parseOutfit } from "../mochi/wardrobe";
import { glowColor } from "../mochi/skin-outfits";
import { UploadCanvas } from "../upload/canvas";
import { USC, UploadSeq, uploadProgressCurve } from "../upload/sequence";
import { dominantPct, planColor } from "../core/plan";
import { language, t, tl } from "../i18n/i18n";
import { claudeCompactPillVisible, closePlanCard, openPlanColor, planCardOpen } from "../views/usage";
import { buildHeader, buildViews, type ViewActions, type ViewHost } from "../views/views";
import { h } from "../views/dom";
import { buildSessionDropList, type SessionDropList } from "../views/session-drop";
import { DROP_TEXT_RIGHT_WITH_LIST, dropTargetAt, dropTargets } from "../core/launch";
import { IslandStateMachine } from "./fsm";
import { refreshHookPills } from "./integrations";
import { restoreAlertFocus } from "./hooks";
import { DesktopLink } from "./desktop";
import type { ViewCommand } from "./shortcuts";
import { DRAG_THRESHOLD } from "../mochi/desktop-logic";
import { Updates } from "./update";
import { UPDATE_BLUE, showsUpdateHint } from "../whats-new/whats-new";

const BOT_OVERHANG = 40;
const UPDATE_BLUE_RGB = hexToRGB(UPDATE_BLUE);
const CLAUDE_DESKTOP_ID = "agent_claude-desktop";

/** The window a session runs in; sessions from the Claude desktop app live there, not in a terminal. */
function openSessionWindow(task: AgentTask | null | undefined) {
  if (task?.id === CLAUDE_DESKTOP_ID) void Bridge.openClaudeDesktop();
  else void Bridge.openSession(task?.sessionId ?? null, task?.sessionCwd ?? null);
}

/** Extra canvas on each side of Mochi, for the witch hat's brim and the Santa hat's tip. */
const BOT_SIDE = 24;
/** The bot canvas's smallest bitmap (see drawBot): the biggest Mochi of the island. */
const BOT_CANVAS_MIN = 120;
/** Same margin as the Rust hit test (src-tauri/src/island.rs). */
const HIT_MARGIN = 14;

/** The views with a text field: the island takes the keyboard while one is on. */
const TYPING_VIEWS: ReadonlySet<IslandViewName> = new Set(["prompt", "launch"]);

/** The three views the drop sequence owns; leaving them stops the engine. */
const UPLOAD_VIEWS: ReadonlySet<IslandViewName> = new Set(["upload", "uploading", "choose"]);

/** Seconds between the drop and the moment the progress bar starts filling. */
const PRE_PROGRESS = USC.T_PROG_START - USC.T_DROP;

/** The compact plan gauge's distance from the island's end: past the agents' dots, or alone. */
const PLAN_INSET_WITH_DOTS = 58;
const PLAN_INSET = 20;

/** Standing up on a side edge, the clock between Mochi and what sits at the bottom. */
const UPRIGHT_CLOCK = {
  /** Mochi ends this far down the island. */
  top: 50,
  /** The agents' dots take the island's last 56 px. */
  bottomDots: 56,
  /** Nothing at the bottom: as much room as above, so the clock is centred. */
  bottom: 50,
  /** Between the clock and the plan gauge. */
  gap: 6,
};

const modeOrder = (m: IslandMode) => (m === "hidden" ? 0 : m === "compact" ? 1 : 2);

/** Width the compact island gains for the plan pill next to the clock. */
const COMPACT_PLAN_ROOM = 64;

/** Mochi in the compact island under GNOME's panel: small enough to show whole. */
const COMPACT_BOT_D_PANEL = 13;

export class Island {
  readonly fsm = new IslandStateMachine();
  /** Mochi on the desktop: his life cycle and the drag out of the island. */
  readonly desktop: DesktopLink;

  private root: HTMLElement;
  private islandEl!: HTMLElement;
  private clipEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private viewsEl!: HTMLElement;
  private botCanvas!: HTMLCanvasElement;
  private botGlow!: HTMLElement;
  private greetingCanvas!: HTMLCanvasElement;
  private miniGrid!: HTMLElement;
  private clockEl!: HTMLElement;
  private clockTimer?: number;
  /** The closed island's one line (core/closed.ts), and what it last showed. */
  private closedEl!: HTMLElement;
  private closedDot!: HTMLElement;
  private closedText!: HTMLElement;
  private closedKey = "";
  /** Width of the closed island for what it shows now. */
  private closedW = 120;
  /** Mochi's little life in the closed island: where he looks, and until when
   *  the loop runs for what he is doing (a blink, a glance). */
  private closedLook = { x: 0, y: 0 };
  private closedAwakeUntil = 0;
  private closedLife: number | null = null;
  /** The size the window was last folded to, so a new one is only sent on a change. */
  private collapsedTo = { w: 0, h: 0 };
  private countdown!: HTMLElement;
  private compactPlan!: HTMLElement;
  private compactPlanDot!: HTMLElement;
  private compactPlanLabel!: HTMLElement;
  private wakeStrip!: HTMLElement;

  private header!: ViewHost;
  /** What the cards' buttons do, for answers given in Mochi's room. */
  private cardActions!: ViewActions;
  private views!: Map<IslandViewName, ViewHost>;
  private uploadCanvas!: UploadCanvas;
  /** The sessions listed on the drop card while a file is over it. */
  private sessionDrop!: SessionDropList;

  private width = new Tracked(NOTCH_W);
  private height = new Tracked(0);
  private radius = new Tracked(ROUNDED_CORNER);
  private botCx = new Spring(46);
  private botCy = new Spring(16);
  private botSize = new Spring(10);

  private engine = new BotEngine();
  private greeting = new Greeting();
  private greetingShown = false;
  private seasons = new SeasonCache();

  private running = false;
  private lastFrame = 0;
  private dirty = true;
  private canvasPx = 0;
  /** The pixel ratio Mochi's bitmap was sized for: it changes with the monitor. */
  private canvasDpr = 0;

  // Rust starts the window at full size so the launch greeting has room.
  private collapsed = false;
  private collapseTimer: number | null = null;
  private wasInIsland = false;
  /** A reply is being typed in a card (WhatsApp): the island stays open. */
  private holdingOpen = false;
  /** Last shape handed to Rust for the click-through test. */
  private pushedRect = { x: -1, y: -1, w: -1, h: -1 };

  // Bot hover → love (IslandWindowController.botHoverIn)
  private botHovering = false;
  private botHoverTimer: number | null = null;
  private lastLoveTime = 0;
  private botHoverStart = { x: 0, y: 0 };

  private confusedRecovery: number | null = null;
  private prevViewBeforeConfused: IslandViewName = "overview";
  private lastSyncedView: IslandViewName | null = null;

  /** The launch greeting ended, or the island came out of hidden — two of the
   *  moments the Monday recap may open (see src/recap/recap.ts). */
  onGreetingDone: (() => void) | null = null;
  onWake: (() => void) | null = null;

  /** Where a press on Mochi started: moving past DRAG_THRESHOLD drags him out. */
  private botPress: { x: number; y: number } | null = null;

  /** The next reveal from hidden makes no peek (music starting, as on macOS). */
  private silentReveal = false;

  /** Drop sequence bookkeeping: last tick played, and whether the ✓ has fired. */
  private uploadTens = 0;
  private uploadDone = false;
  private dragLeaveTimer: number | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.desktop = new DesktopLink({
      reveal: () => this.reveal(),
      wardrobeFromDesktop: () => this.wardrobeFromDesktop(),
      dizzyFromDesktop: () => this.handleDizzy(),
    });
    this.build();
    this.wireFsm();
    this.wireInput();
    this.engine.onDizzy = () => this.handleDizzy();
    this.greeting.onComplete = () => {
      this.fsm.greetComplete();
      this.onGreetingDone?.();
    };
    State.subscribe(() => {
      this.dirty = true;
      this.ensureRunning();
    });
  }

  /** The request has its answer: the card goes and the session carries on. */
  private closeApproval() {
    State.endApproval();
    if (State.pendingApproval) {
      const view = State.pendingApproval.questions ? "question" : "approval";
      this.setView(view);
      Sound.play(view);
      return;
    }
    this.fsm.pinned = false;
    this.setView(State.defaultView());
  }

  /**
   * A click under Mochi's room (hub/pages/room.ts): the card's own Deny, Allow
   * or Reply in terminal, for the request it was shown, and only while that
   * request is still the one waiting.
   */
  answerFromRoom(requestId: string, decision: "allow" | "deny" | "terminal") {
    if (State.pendingApproval?.requestId !== requestId || State.pendingApproval.questions) return;
    if (decision === "terminal") this.cardActions.answerInTerminal();
    else this.cardActions.decide(decision);
  }

  /**
   * Folds a card that is waiting for an answer down to the compact island,
   * without answering it (Mac #290). Nothing is decided: the request keeps
   * waiting, the island stays on screen, and opening it shows the card again.
   */
  foldApproval() {
    if (!State.pendingApproval || State.mode !== "expanded") return;
    State.isPinned = true;
    this.fsm.pinned = true;
    this.fsm.forcePetit();
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────

  private build() {
    const actions: ViewActions = {
      setView: (v) => this.setView(v),
      cancelDrop: () => this.discardDrop(),
      collapse: () => this.collapse(),
      foldApproval: () => this.foldApproval(),
      setFocus: (id) => {
        State.setFocus(id);
        Sound.play("blip");
        // A pill with a waiting request opens on its card: going back to it
        // after looking at another pill brings the card up again.
        const req = State.pendingApproval;
        const task = State.focusTask;
        if (req?.pillId === id) this.setView(req.questions ? "question" : "approval");
        // Settings → General → Clicking an agent opens its window.
        else if (State.settings.clickOpensWindow && task && (task.sessionId || task.id === CLAUDE_DESKTOP_ID)) {
          openSessionWindow(task);
        }
      },
      openTerminal: () => openSessionWindow(State.focusTask),
      // The ↗ button — same targets as openAgentTarget() on macOS.
      openTarget: () => {
        const task = State.focusTask;
        if (!task) return;
        const urls: Record<string, string> = {
          integration_resend: "https://resend.com/emails",
          integration_vercel: "https://vercel.com/dashboard",
          integration_github: "https://github.com/pulls",
          integration_stripe: "https://dashboard.stripe.com/payments",
          integration_notion: "https://notion.so",
          integration_calcom: "https://app.cal.com/bookings",
        };
        if (task.id === CLAUDE_DESKTOP_ID) void Bridge.openClaudeDesktop();
        else if (task.id === "integration_claude" || task.sessionId) {
          void Bridge.openSession(task.sessionId ?? null, task.sessionCwd ?? null);
        } else if (task.id === "integration_n8n") void Bridge.openN8n();
        // WhatsApp Desktop at the open conversation; WhatsApp Web when it isn't installed.
        else if (task.id === "integration_whatsapp") void Bridge.whatsappOpenApp();
        else if (task.id === "integration_gitea") void Bridge.openGitea();
        else if (task.id === SPOTIFY_ID) void Bridge.spotifyOpen();
        else if (task.id === YANDEX_MUSIC_ID) void Bridge.yandexMusicOpen();
        else if (urls[task.id]) void Bridge.openUrl(urls[task.id]);
      },
      openUrl: (url) => {
        if (url) void Bridge.openUrl(url);
      },
      decide: (d) => {
        const req = State.pendingApproval;
        void Bridge.log(`decide ${d} req=${req?.requestId ?? "none"}`);
        if (!req) return;
        Sound.play(d === "deny" ? "blip" : "approve");
        void Bridge.approvalDecision(req.requestId, d);
        this.closeApproval();
      },
      answer: (answers) => {
        const req = State.pendingApproval;
        if (!req) return;
        Sound.play("approve");
        void Bridge.approvalAnswer(req.requestId, answers);
        this.closeApproval();
      },
      answerInTerminal: () => {
        const req = State.pendingApproval;
        if (!req) return;
        Sound.play("blip");
        void Bridge.approvalDecline(req.requestId);
        this.closeApproval();
      },
      toggleSound: () => {
        State.settings.soundEnabled = !State.settings.soundEnabled;
        Sound.setEnabled(State.settings.soundEnabled);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setVolume: (v) => {
        State.settings.soundVolume = v;
        Sound.setVolume(v);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setAutoClose: (s) => {
        State.settings.autoCloseInterval = s;
        this.fsm.homeToPetitDelay = s;
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      openSettingsWindow: () => void Bridge.openSettingsWindow(),
      blip: () => Sound.play("blip"),
      chooseOutfit: (selection) => {
        if (parseOutfit(State.settings.mochiOutfit) === selection) return;
        State.settings.mochiOutfit = selection;
        void Bridge.saveSettings(State.settings);
        Sound.play("pop");
        this.engine.triggerEmote("proud");
        State.notify();
      },
      previewOutfit: (outfit) => {
        State.wardrobePreview = outfit;
        State.notify();
      },
      keyboard: (on) => {
        // The chat and launch views manage the keyboard on their own.
        if (on) void Bridge.focusWindow(true);
        else if (!TYPING_VIEWS.has(State.view) && State.mode === "expanded") void Bridge.focusWindow(false);
      },
      launched: () => {
        Sound.play("send");
        this.engine.triggerEmote("happy");
        this.collapse();
      },
      holdOpen: (on) => {
        if (this.holdingOpen === on) return;
        this.holdingOpen = on;
        if (on) {
          this.fsm.pinned = true;
          this.fsm.cancelTimers();
        } else {
          this.fsm.pinned = State.isPinned || State.pendingApproval != null;
          if (!this.fsm.pinned && !this.wasInIsland && this.fsm.state === "home") this.fsm.mouseLeft();
        }
      },
    };

    this.wakeStrip = h("div", { id: "wake-strip" });
    this.closedDot = h("span", { class: "dot" });
    this.closedText = h("span", { class: "text" });
    this.closedEl = h("div", { id: "island-closed" }, this.closedDot, this.closedText);
    this.botGlow = h("div", { id: "bot-glow" });
    this.botCanvas = h("canvas", { id: "bot-canvas" });
    this.greetingCanvas = h("canvas", { id: "greeting-canvas" });
    this.miniGrid = h("div", { id: "mini-grid" });
    this.clockEl = h("div", { id: "island-clock" });
    this.countdown = h("div", { id: "countdown" });
    this.compactPlanDot = h("i", { class: "compact-plan-dot" });
    this.compactPlanLabel = h("span", { class: "compact-plan-label" });
    this.compactPlan = h(
      "button",
      {
        id: "compact-plan",
        title: tl("Claude plan usage"),
        onmousedown: (e) => {
          e.stopPropagation();
        },
        onclick: (e) => {
          e.stopPropagation();
          const me = e as MouseEvent;
          if (me.button === 0) this.openClaudePlan();
        },
      },
      this.compactPlanDot,
      this.compactPlanLabel,
    );

    this.cardActions = actions;
    this.header = buildHeader(actions);
    this.views = buildViews(actions, () => this.animateGeometry(false));
    this.viewsEl = h("div", { id: "views" });
    for (const v of this.views.values()) this.viewsEl.append(v.el);
    this.contentEl = h("div", { id: "content" }, this.header.el, this.viewsEl);

    // The drop sequence draws the card, the bar and its own Mochi. It sits under
    // the header, which stays visible on top of it exactly as on macOS.
    this.uploadCanvas = new UploadCanvas({
      ask: () => {
        State.promptContext = State.droppedFile
          ? { kind: "file", name: State.droppedFile.name, path: State.droppedFile.path }
          : null;
        this.setView("prompt");
      },
      cancel: () => this.discardDrop(),
    });
    this.sessionDrop = buildSessionDropList();
    this.uploadCanvas.el.append(this.sessionDrop.el);

    this.clipEl = h(
      "div",
      { id: "island-clip" },
      this.greetingCanvas,
      this.uploadCanvas.el,
      this.contentEl,
    );
    this.islandEl = h(
      "div",
      { id: "island" },
      this.clipEl,
      this.botGlow,
      this.botCanvas,
      this.miniGrid,
      this.compactPlan,
      this.clockEl,
      this.closedEl,
      this.countdown,
    );

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
    this.greetingCanvas.height = Math.round(150 * dpr);
    this.greetingCanvas.style.width = `${EXPANDED_W}px`;
    this.greetingCanvas.style.height = "150px";

    this.root.append(this.wakeStrip, this.islandEl);
    this.applyGeometry();
  }

  // ── FSM ─────────────────────────────────────────────────────────────────────

  private wireFsm() {
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    this.fsm.onTransition = (from, to) => {
      // The greeting is over, however it ended: back to his desktop spot.
      if (from === "coucou" && to !== "coucou") this.desktop.launch();
      switch (to) {
        case "hidden":
          this.setMode("hidden");
          break;
        case "petit":
          if (from === "coucou") this.greeting.interrupt();
          else if (from === "hidden" && !this.silentReveal) Sound.play("peek");
          this.setMode("compact");
          if (from === "coucou") State.view = State.defaultView();
          if (!this.wasInIsland) this.fsm.mouseLeft();
          break;
        case "home":
          this.expand(this.openingView());
          if (!this.wasInIsland) this.fsm.mouseLeft();
          // Hooks may have been installed in a terminal since: the idle cards
          // say so on the next open, without polling while the island is shut.
          void refreshHookPills();
          break;
        case "coucou":
          this.expand("greeting");
          this.greeting.start();
          break;
      }
      State.notify();
      if (from === "hidden") this.onWake?.();
    };
  }

  launch() {
    this.fsm.launch();
  }

  // ── Mode / view ─────────────────────────────────────────────────────────────

  private setMode(mode: IslandMode) {
    const prev = State.mode;
    if (mode === prev) return;
    State.mode = mode;
    if (mode === "expanded") Sound.play("open");
    if (prev === "expanded") {
      Sound.play("close");
      // A folded card is still waiting: it keeps the island pinned.
      if (!State.pendingApproval) State.isPinned = false;
      void Bridge.focusWindow(false);
      // Another pill's alert borrowed the front: the pill you had comes back (Mac).
      restoreAlertFocus();
    }
    if (mode !== "expanded") {
      closePlanCard();
      this.engine.resetMorph();
      // Nothing can be seen of the sequence once the island is shut, and leaving
      // it running would keep the frame loop awake — the island must cost
      // nothing while hidden.
      UploadSeq.deactivate();
    }
    // Folding all the way: the closed island's width for what it will show.
    if (mode === "hidden") this.updateClosed();
    else this.closedEl.classList.remove("on");
    this.scheduleClosedLife();
    this.updateWindowCollapsed();
    this.animateGeometry(modeOrder(mode) < modeOrder(prev));
    State.notify();
  }

  /** True while the drop sequence owns the island body. */
  private get uploadActive(): boolean {
    return State.mode === "expanded" && UploadSeq.isActive && UPLOAD_VIEWS.has(State.view);
  }

  /** Navigating out of the drop flow ends the sequence, as on macOS. */
  private stopSequenceIfLeaving(view: IslandViewName) {
    if (UploadSeq.isActive && !UPLOAD_VIEWS.has(view)) UploadSeq.deactivate();
  }

  /** Click on compact plan gauge: opens the Claude plan card on the overview. */
  openClaudePlan() {
    Sound.resume();
    State.lastActivity = performance.now();
    this.fsm.userInteracted();
    State.planDetailIsCodex = false;
    State.showingPlanDetail = true;
    this.fsm.forceHome();
    this.expand("overview");
    State.notify();
  }

  expand(view: IslandViewName) {
    this.stopSequenceIfLeaving(view);
    if (view !== "overview") closePlanCard();
    State.view = view;
    if (State.mode !== "expanded") this.setMode("expanded");
    else this.animateGeometry(false);
    State.lastActivity = performance.now();
    State.notify();
  }

  setView(view: IslandViewName) {
    this.stopSequenceIfLeaving(view);
    if (view !== "overview") closePlanCard();
    if (State.mode !== "expanded") {
      this.fsm.forceHome();
      State.view = view;
      this.animateGeometry(false);
      State.notify();
      return;
    }
    const grew = VIEW_LAYOUTS[view].height >= VIEW_LAYOUTS[State.view].height;
    State.view = view;
    State.lastActivity = performance.now();
    this.animateGeometry(!grew);
    State.notify();
  }

  collapse() {
    // A waiting card is only ever folded, never dropped by a close.
    if (State.pendingApproval) {
      this.foldApproval();
      return;
    }
    State.isPinned = false;
    this.fsm.pinned = false;
    // Drive the state machine rather than the mode: setting the mode behind its
    // back left it thinking the island was still open, and a click on the compact
    // island then did nothing — the island could never be reopened.
    this.fsm.forcePetit();
  }

  /** Alert from the hook server: open on this view. Pinned alerts never auto-close. */
  alert(view: IslandViewName) {
    this.fsm.pinned = State.isPinned;
    this.fsm.forceHome();
    this.expand(view);
  }

  /** A new Coucou waits and Mochi has nothing else to say (he is blue). */
  private updateHintOn(): boolean {
    return !State.paused && showsUpdateHint(Updates.waiting(), State.effectiveState, State.pendingApproval != null);
  }

  /**
   * What a click or a hover opens on: while Mochi is blue, the new version
   * ("Coucou X is out", Update now); otherwise the usual view. A waiting
   * permission or question always comes first.
   */
  private openingView(): IslandViewName {
    return this.updateHintOn() ? "update" : State.defaultView();
  }

  reveal() {
    this.fsm.reveal();
  }

  /** Music started playing: the compact island, without the peek sound (musicReveal). */
  revealSilently() {
    this.silentReveal = true;
    this.fsm.reveal();
    this.silentReveal = false;
  }

  /** Right-click on Mochi: wardrobe open ↔ back to the usual view. */
  toggleWardrobe() {
    if (State.paused || State.mode === "hidden") return;
    // The greeting and the drop sequence draw a Mochi of their own.
    if (State.mode === "expanded" && (State.view === "greeting" || this.uploadActive)) return;
    if (State.mode === "expanded" && State.view === "wardrobe") this.setView(State.defaultView());
    else this.setView("wardrobe");
  }

  /**
   * Right-click on the desktop Mochi (macOS openWardrobeFromDesktop): opens the
   * wardrobe from any state, or goes back if it is already open.
   */
  wardrobeFromDesktop() {
    this.wardrobeAnywhere();
  }

  /**
   * The wardrobe from any state — compact or hidden island included — or back
   * to the usual view if it is already open. The desktop Mochi's right-click
   * and the wardrobe shortcut (`open-wardrobe`) both land here.
   */
  wardrobeAnywhere() {
    if (State.mode === "expanded" && State.view === "wardrobe") {
      this.setView(State.defaultView());
      return;
    }
    if (State.paused) return;
    this.alert("wardrobe");
  }

  /** An alert stopped waiting for an answer: let the island auto-close again. */
  dropPin() {
    this.fsm.pinned = false;
    // The countdown the pin held back starts now, if the mouse is elsewhere.
    if (!this.wasInIsland) this.fsm.mouseLeft();
  }

  // ── Keyboard shortcuts (island/shortcuts.ts) ────────────────────────────────

  emote(name: BotEmoteName) {
    this.engine.triggerEmote(name);
    this.ensureRunning();
  }

  /** Ctrl+P: keep the open island from folding away, or let it fold again. */
  setPinned(on: boolean) {
    State.isPinned = on;
    this.fsm.pinned = on;
    if (on) {
      // The countdown bar reads the state machine's deadline, cleared with it.
      this.fsm.cancelTimers();
    } else if (!this.wasInIsland && this.fsm.state === "home") {
      this.fsm.mouseLeft();
    }
    State.notify();
  }

  /** The island takes the keyboard, so its own shortcuts work (Mac: makeKey).
   *  It gives it back when it closes, or when the chat is left. */
  takeKeyboard() {
    void Bridge.focusWindow(true);
  }

  /** No click comes with a keyboard shortcut, so the island takes the keyboard outright. */
  grabKeyboard() {
    void Bridge.grabKeyboard();
  }

  /** The desktop shortcut needs a desktop Mochi: none on GNOME's Wayland. */
  canLeaveIsland(): boolean {
    return this.desktop.supported;
  }

  /** The desktop shortcut (macOS DesktopMochiController.flyOutOrHome). */
  flyOutOrHome() {
    // The greeting and the drop sequence draw a Mochi of their own: he stays
    // for them, as he does for a drag (canDragOut).
    const busy = State.mode === "expanded" && (State.view === "greeting" || this.uploadActive);
    if (busy && !State.mochiOnDesktop) return;
    this.desktop.flyOutOrHome();
  }

  /** Ctrl+O / Ctrl+E go to the view on screen. */
  viewCommand(command: ViewCommand) {
    this.views.get(State.view)?.command?.(command);
  }

  // ── File drop ───────────────────────────────────────────────────────────────

  private onDragDrop(e: DragDropPayload) {
    if (e.type !== "over") void Bridge.log(`drag ${e.type} ${e.paths?.length ?? 0} file(s)`);
    if (State.paused) return;
    if (this.dragLeaveTimer != null && e.type !== "leave") {
      window.clearTimeout(this.dragLeaveTimer);
      this.dragLeaveTimer = null;
    }
    // Tauri's own drag events say where the pointer is (Linux, where the page
    // hears no mouse during a drag); Windows has the cursor poll (onCursor).
    if (e.position && e.type !== "leave") {
      const dpr = window.devicePixelRatio || 1;
      const rect = this.islandRect();
      this.updateDropTarget(e.position.x / dpr - rect.x, e.position.y / dpr - rect.y);
    }
    switch (e.type) {
      case "enter":
      case "over": {
        if (State.fileDragOver) return;
        State.fileDragOver = true;
        this.engine.animateMorph(1);
        // enterZone must run before the island expands, so the sequence is
        // already active by the time the view becomes `upload`.
        UploadSeq.enterZone(State.mouseInIsland.x, State.mouseInIsland.y);
        this.alert("upload");
        break;
      }
      case "leave": {
        State.dropSessionTarget = null;
        if (!State.fileDragOver) return;
        State.fileDragOver = false;
        this.engine.animateMorph(0);
        // The island stays open briefly for recovery, but auto-exits upload mode
        // if the drop occurred outside or the drag was aborted.
        UploadSeq.exitZone();
        State.notify();
        if (this.dragLeaveTimer != null) window.clearTimeout(this.dragLeaveTimer);
        this.dragLeaveTimer = window.setTimeout(() => {
          this.dragLeaveTimer = null;
          if (!State.fileDragOver && State.view === "upload") {
            this.engine.animateMorph(0);
            this.setView(State.defaultView());
            if (!this.wasInIsland) {
              this.fsm.mouseLeft();
            }
          }
        }, 800);
        break;
      }
      case "drop": {
        State.fileDragOver = false;
        // Let go over one of the sessions on the drop card: into its prompt.
        const target = State.dropSessionTarget;
        State.dropSessionTarget = null;
        if (target && e.paths?.length) {
          this.dropIntoSession(target, e.paths);
          return;
        }
        const path = e.paths?.[0];
        if (!path) {
          this.engine.animateMorph(0);
          this.setView(State.defaultView());
          return;
        }
        this.swallow(path);
        break;
      }
    }
  }

  /** The session pill under the pointer on the drop card (island points), if any. */
  private updateDropTarget(x: number, y: number) {
    const targets = State.view === "upload" && State.fileDragOver && !UploadSeq.dropped ? dropTargets(State.tasks) : [];
    const i = targets.length > 0 ? dropTargetAt(x, y, targets.length) : null;
    State.dropSessionTarget = i == null ? null : targets[i].id;
  }

  /**
   * A file let go over a session on the drop card (SessionDrop.send): the
   * island folds, Rust brings the session's window forward and pastes the
   * paths there. When it can only copy them, a note says so.
   */
  private dropIntoSession(taskId: string, paths: string[]) {
    const task = State.tasks.find((x) => x.id === taskId);
    UploadSeq.deactivate();
    this.engine.animateMorph(0);
    this.setView(State.defaultView());
    this.collapse();
    if (!task?.sessionId) return;
    void Bridge.log(`drop: ${paths.length} file(s) into ${task.name}`);
    void Bridge.dropIntoSession(task.sessionId, task.sessionCwd ?? null, paths).then((outcome) => {
      if (outcome === "pasted") {
        Sound.play("send");
        this.engine.triggerEmote("happy");
        return;
      }
      Sound.play("error");
      if (outcome !== "copied") return;
      State.noteMessage = t("Copied: paste it into the session's terminal.");
      this.alert("note");
      window.setTimeout(() => {
        if (State.mode === "expanded" && State.view === "note") this.collapse();
      }, 4000);
    });
  }

  /**
   * Mochi eats the file. Nothing here waits on the file system: the copy into
   * the inbox runs in the background and swaps the path in when it lands, so a
   * slow disk can never stall the animation — same as FileDropHandler on macOS.
   */
  private swallow(path: string) {
    const name = path.split(/[\\/]/).pop() || "file";
    State.droppedFile = { name, path };
    State.promptContext = { kind: "file", name, path };
    State.chatHistory = [];
    void Bridge.chatReset();

    UploadSeq.performDrop(State.uploadDuration);
    this.uploadTens = 0;
    this.uploadDone = false;

    this.engine.gulp();
    Sound.play("approve");
    this.engine.triggerEmote("happy");
    this.engine.animateMorph(0);

    State.uploadProgress = 0;
    this.setView("uploading");
    this.ensureRunning();

    void Bridge.ingestFile(path)
      .then((file) => {
        // Cancelled (or replaced by another drop) while the copy was running.
        if (State.droppedFile?.path !== path) return;
        State.droppedFile = { name: file.name, path: file.path };
        State.promptContext = { kind: "file", name: file.name, path: file.path };
        State.notify();
      })
      .catch((err) => {
        if (State.droppedFile?.path !== path) return;
        UploadSeq.deactivate();
        State.noteMessage = String(err).replace(/^Error:\s*/, "");
        this.engine.animateMorph(0);
        this.setView("note");
        Sound.play("error");
        window.setTimeout(() => {
          // Only the note still on screen: setView would reopen a folded island
          // and replace a view the user opened since.
          if (State.mode === "expanded" && State.view === "note") this.setView(State.defaultView());
        }, 2400);
      });
  }

  /** "Cancel" on the dropped file: forget it, so the chat does not pick it up. */
  private discardDrop() {
    State.droppedFile = null;
    State.promptContext = null;
    this.setView(State.defaultView());
  }

  /**
   * Sounds and view changes hung off the canvas timeline: a `tick` every 10 %,
   * the ✓ chime when the bar completes, then `choose` once Mochi has grown back.
   */
  private stepSequence() {
    const since = UploadSeq.sinceDrop();
    if (since == null) return;
    const dur = State.uploadDuration;
    const p = Math.max(0, Math.min(1, (since - PRE_PROGRESS) / dur));

    // The bar and the percentage follow the same eased curve as Mochi.
    State.uploadProgress = uploadProgressCurve(p);
    if (State.view === "uploading") this.views.get("uploading")?.sync();

    const tens = Math.floor(p * 10);
    if (tens > this.uploadTens && tens < 10) {
      this.uploadTens = tens;
      Sound.play("tick");
    }

    if (!this.uploadDone && since >= PRE_PROGRESS + dur) {
      this.uploadDone = true;
      Sound.play("approve");
      this.engine.triggerEmote("happy");
    }
    // The extra second is the grow-back, after which the choose card is up.
    if (since >= PRE_PROGRESS + dur + 1 && State.view === "uploading") {
      this.setView("choose");
    }
  }

  // ── Geometry ────────────────────────────────────────────────────────────────

  /** The closed island stays on screen (anything but "hidden"). */
  private get closedShows(): boolean {
    return closedIsland(State.settings.closedIsland) !== "hidden";
  }

  /**
   * On the left or right edge the closed and compact island stand up
   * (core/position.ts): the class turns their text, the sizes swap.
   */
  private get upright(): boolean {
    return standsUp(this.shownEdge, State.mode);
  }

  /** Puts the island's class in step, before anything is measured or sized. */
  private syncUpright(): boolean {
    const up = this.upright;
    this.islandEl.classList.toggle("upright", up);
    return up;
  }

  /** On the left or right edge the open overview is a column (core/position.ts). */
  private get sideColumn(): boolean {
    return sideColumn(this.shownEdge, State.mode, State.view);
  }

  /** The column's height, as last measured from what its view holds. */
  private sideH = 0;
  /** The island's height on a side, as last fitted to its view (refitSide). */
  private sideFitH = 0;

  private targetSize(): { w: number; h: number; r: number } {
    const flat = this.flatSize();
    if (this.syncUpright()) return { w: flat.h, h: flat.w, r: flat.r };
    // The column's CSS must be on before its view is measured.
    const column = this.sideColumn;
    this.islandEl.classList.toggle("side", column);
    if (!column) {
      return { ...flat, w: this.cardWidth(this.shownEdge, flat.w), h: this.cardHeight(this.shownEdge, flat.h) };
    }
    this.sideH = this.measureSideColumn();
    return { w: SIDE_COLUMN_W, h: this.sideH, r: flat.r };
  }

  /**
   * The open card's width on `edge` (core/position.ts sideCardWidth). A file
   * being dragged in is drawn by src/upload for the full 640 px (USC.W): the
   * card is full width again for it.
   */
  private cardWidth(edge: IslandEdge, w: number): number {
    return sideCardWidth(edge, State.mode, this.uploadActive ? "uploading" : State.view, w);
  }

  /** The open card's height on `edge`: the empty chat is lower on a side (core/position.ts sideChatHeight). */
  private cardHeight(edge: IslandEdge, h: number): number {
    return sideChatHeight(edge, State.mode, State.view, h, this.views.get("prompt")?.bare?.() ?? true);
  }

  /** The column's height: its view as drawn, with the header and padding. */
  private measureSideColumn(): number {
    const viewH = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const content = this.views.get(State.view)?.el.offsetHeight ?? 0;
    return sideColumnHeight(content > 0 ? content : VIEW_LAYOUTS[State.view].height - 52, viewH);
  }

  /** The island's size lying along the top edge. */
  private flatSize(): { w: number; h: number; r: number } {
    if (State.mode === "hidden" && this.closedShows) {
      return { w: this.closedW, h: CLOSED_H, r: 10 };
    }
    let { w, h } = islandSize(State.mode, State.view, State.chatHistory.length);
    // The clock and the plan pill side by side need more room than the compact
    // island has: it widens by the pill, or the pill sits on the time.
    if (State.mode === "compact" && State.settings.showClock && claudeCompactPillVisible()) {
      w += COMPACT_PLAN_ROOM;
    }
    if (State.mode === "expanded" && State.view === "question" && State.pendingApproval?.questions) {
      h = QUESTION_PICKER_H;
    }
    const r = State.mode === "expanded" ? EXPANDED_CORNER : ROUNDED_CORNER;
    return { w, h, r };
  }

  private animateGeometry(shrinking: boolean) {
    const { w, h, r } = this.targetSize();
    if (shrinking) {
      this.width.curveTowards(w);
      this.height.curveTowards(h);
      this.radius.curveTowards(r);
    } else {
      this.width.springTo(w);
      this.height.springTo(h);
      this.radius.springTo(r);
    }
    this.ensureRunning();
  }

  private applyGeometry() {
    const w = this.width.value;
    const hh = this.height.value;
    const r = this.radius.value;
    // Open under GNOME's top panel: the island still hangs from the top edge,
    // its content starts below the panel (which takes the clicks over it).
    const inset = this.contentTop();
    this.islandEl.style.width = `${w}px`;
    this.islandEl.style.height = `${hh + inset}px`;
    this.islandEl.style.borderTop = inset > 0 ? `${inset}px solid #000` : "";
    const placed = this.placed(w, hh + inset, r);
    this.islandEl.style.borderRadius = placed.radius;
    this.islandEl.style.left = `${placed.x}px`;
    this.islandEl.style.top = `${placed.y}px`;
    // These follow the island as it resizes, so they belong here rather than in
    // the state-driven DOM sync.
    const upright = this.syncUpright();
    this.miniGrid.style.left = `${upright ? w / 2 - 14.5 : w - 40 - 14.5}px`;
    this.miniGrid.style.top = `${upright ? hh - 40 - 14.5 : hh / 2 - 14.5}px`;
    this.clockEl.style.height = upright ? "" : `${hh}px`;
    this.clockEl.style.width = upright ? `${w}px` : "";
    this.greetingCanvas.style.left = `${(w - EXPANDED_W) / 2}px`;
    this.uploadCanvas.el.style.left = `${(w - EXPANDED_W) / 2}px`;

    const rect = { x: placed.x, y: placed.y, w, h: hh + inset };
    const p = this.pushedRect;
    const moved = Math.abs(p.x - rect.x) > 0.5 || Math.abs(p.y - rect.y) > 0.5;
    if (moved || Math.abs(p.w - rect.w) > 0.5 || Math.abs(p.h - rect.h) > 0.5) {
      this.pushedRect = rect;
      void Bridge.setIslandRect(rect.x, rect.y, rect.w, rect.h);
    }
  }

  /** Island rect in window coordinates (origin top-left of the 720×320 window). */
  private islandRect(): { x: number; y: number; w: number; h: number } {
    const w = this.width.value;
    const hh = this.height.value;
    const { x, y } = this.placed(w, hh, this.radius.value);
    return { x, y: y + this.contentTop(), w, h: hh };
  }

  /** How long the CSS glide of `#island.edge-moving` lasts (style.css, GLIDE_MS in island.rs). */
  private edgeGlide: number | null = null;
  /** The edge the island is drawn against: the setting's, except during the leap. */
  private shownEdge: IslandEdge = "top";
  /** While Mochi leaps to the new edge: the timer that brings the island out if Rust never does. */
  private edgeJump: number | null = null;
  /** Mochi is out of the island, leaping (desktop::desktop_mochi_leap): not drawn here. */
  private leaping = false;
  /** The edge the island leaps to (edge-jump "retract:from:to"). */
  private jumpTo: IslandEdge | null = null;
  /** Hides the folded island once its fold is over (class edge-away). */
  private edgeAway: number | null = null;
  /** Mochi is drawn in the island right now (updateBotTargets). */
  private botShown = false;

  private showEdge(edge: IslandEdge) {
    this.shownEdge = edge;
    document.documentElement.dataset.edge = edge;
  }

  /**
   * Mochi's leap between edges (desktop::desktop_mochi_leap): "retract" folds
   * the island into the edge it is on, "emerge" brings it out of the new one
   * with a bounce. The island stays folded at most a few seconds, whatever
   * Rust says or does not say.
   */
  edgeJumpPhase(phase: string) {
    if (phase.startsWith("retract")) {
      // "retract:top:bottom": the edge it leaves and the one it goes to.
      // settings-changed comes after this, or may have come first.
      const [, from, to] = phase.split(":");
      if (from != null) this.showEdge(islandEdge(from));
      this.jumpTo = to != null ? islandEdge(to) : null;
      if (this.edgeJump != null) window.clearTimeout(this.edgeJump);
      this.edgeJump = window.setTimeout(() => {
        this.edgeJumpPhase("emerge");
        this.edgeJumpPhase("land");
      }, 3000);
      this.islandEl.classList.remove("edge-moving", "edge-emerge", "edge-away");
      this.applyGeometry();
      const leap = this.leapPoints();
      // It folds at once, before Rust moves the window to the new edge
      // (LEAP_CROUCH_MS), and stays out of sight until it emerges there: never
      // seen on the old edge's spot in the moved window.
      this.islandEl.classList.add("edge-retract");
      if (this.edgeAway != null) window.clearTimeout(this.edgeAway);
      this.edgeAway = window.setTimeout(() => {
        this.edgeAway = null;
        if (this.islandEl.classList.contains("edge-retract")) this.islandEl.classList.add("edge-away");
      }, 170);
      void Bridge.desktopLeap(leap.from, leap.to).then((ok) => {
        // He is out, at his very spot: the island stops drawing him.
        if (ok && this.edgeJump != null) this.leaping = true;
        // No leap (Rust could not find the island window): it has moved the
        // window on its own, and the island comes straight out.
        if (!ok && this.edgeJump != null) {
          window.setTimeout(() => {
            if (this.edgeJump == null) return;
            this.edgeJumpPhase("emerge");
            this.edgeJumpPhase("land");
          }, 200);
        }
        this.ensureRunning();
      });
      return;
    }
    if (phase === "emerge") {
      if (this.edgeJump == null && !this.islandEl.classList.contains("edge-retract")) return;
      this.showEdge(this.jumpTo ?? islandEdge(State.settings.islandPosition));
      this.settleOnEdge();
      if (this.edgeAway != null) window.clearTimeout(this.edgeAway);
      this.edgeAway = null;
      this.islandEl.classList.remove("edge-retract", "edge-away");
      // Restarted even if the class was there: the animation plays from its start.
      void this.islandEl.offsetWidth;
      this.islandEl.classList.add("edge-emerge");
      window.setTimeout(() => this.islandEl.classList.remove("edge-emerge"), 600);
      this.ensureRunning();
      return;
    }
    if (phase === "land") {
      if (this.edgeJump != null) window.clearTimeout(this.edgeJump);
      this.edgeJump = null;
      this.jumpTo = null;
      // A settings change that came during the leap.
      const edge = islandEdge(State.settings.islandPosition);
      if (edge !== this.shownEdge) {
        this.showEdge(edge);
        this.settleOnEdge();
      } else {
        this.applyGeometry();
      }
      if (!this.leaping) return;
      this.leaping = false;
      this.engine.squash();
      Sound.play("pop");
      this.ensureRunning();
    }
  }

  /**
   * Where Mochi's body centre is drawn now and where it will be once the window
   * is on the new edge (island-window logical px), with his width. With no
   * Mochi in the island, he pops out of the middle of its edge, small.
   */
  private leapPoints(): { from: [number, number, number]; to: [number, number, number] } {
    const w = this.width.value;
    const hh = this.height.value;
    const r = this.radius.value;
    const viewW = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const viewH = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const toEdge = this.jumpTo ?? islandEdge(State.settings.islandPosition);
    const now = placeIsland(this.shownEdge, viewW, viewH, w, hh, r);
    // On the new edge the island may stand up, lie down again, or be a column.
    const upThere = standsUp(toEdge, State.mode);
    const columnThere = sideColumn(toEdge, State.mode, State.view);
    const flat = this.flatSize();
    const cardThere = this.cardWidth(toEdge, flat.w);
    const cardHThere = this.cardHeight(toEdge, flat.h);
    const same =
      upThere === this.upright &&
      columnThere === this.sideColumn &&
      cardThere === this.cardWidth(this.shownEdge, flat.w) &&
      cardHThere === this.cardHeight(this.shownEdge, flat.h);
    const [tw, th] = same
      ? [w, hh]
      : upThere
        ? [flat.h, flat.w]
        : columnThere
          ? [SIDE_COLUMN_W, this.sideH > 0 ? this.sideH : flat.h]
          : [cardThere, cardHThere];
    const next = placeIsland(toEdge, viewW, viewH, tw, th, r);
    const size = this.botSize.value;
    if (this.botShown && size > 4) {
      // The engine draws his body centre 0.018 × his width under the canvas middle.
      const lift = 0.018 * size;
      const there = same ? { cx: this.botCx.value, cy: this.botCy.value } : this.botSpot(upThere, tw, columnThere ? flat.h : th);
      return {
        from: [now.x + this.botCx.value, now.y + this.botCy.value + lift, size],
        to: [next.x + there.cx, next.y + there.cy + lift, size],
      };
    }
    const SMALL = 24;
    // The middle of the island's side against the screen's edge, half of him in.
    const onEdge = (p: PlacedIsland, e: IslandEdge): [number, number, number] => {
      const half = SMALL / 2;
      switch (e) {
        case "bottom": return [p.x + w / 2, p.y + hh - half, SMALL];
        case "left": return [p.x + half, p.y + hh / 2, SMALL];
        case "right": return [p.x + w - half, p.y + hh / 2, SMALL];
        default: return [p.x + w / 2, p.y + half, SMALL];
      }
    };
    return { from: onEdge(now, this.shownEdge), to: onEdge(next, toEdge) };
  }

  /** Mochi's spot in an island of `w` × `h`, standing up or not (as updateBotTargets). */
  private botSpot(upright: boolean, w: number, h: number): { cx: number; cy: number } {
    if (State.mode === "hidden" && closedIsland(State.settings.closedIsland) === "mochi") {
      return { cx: w / 2, cy: h / 2 };
    }
    const p = botPosition(State.mode, State.view, upright ? w : h, State.uploadProgress);
    return upright ? { cx: p.cy, cy: p.cx } : { cx: p.cx, cy: p.cy };
  }

  /**
   * The island has just come out of a new edge: it takes its shape there at
   * once, standing up or lying down, Mochi in his place in it.
   */
  private settleOnEdge() {
    this.closedKey = "";
    this.updateClosed();
    const { w, h, r } = this.targetSize();
    this.width.jump(w);
    this.height.jump(h);
    this.radius.jump(r);
    this.updateBotTargets();
    this.botCx.set(this.botCx.target);
    this.botCy.set(this.botCy.target);
    this.applyGeometry();
    this.placeUprightClock(claudeCompactPillVisible());
    if (this.collapsed) this.sendCollapsedSize(true);
  }

  private glideToEdge() {
    this.islandEl.classList.add("edge-moving");
    if (this.edgeGlide != null) window.clearTimeout(this.edgeGlide);
    this.edgeGlide = window.setTimeout(() => {
      this.edgeGlide = null;
      this.islandEl.classList.remove("edge-moving");
    }, 460);
  }

  /** The island against its screen edge (Settings → General → Position). */
  private placed(w: number, h: number, r: number): PlacedIsland {
    const viewW = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const viewH = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    return placeIsland(this.shownEdge, viewW, viewH, w, h, r);
  }

  /** GNOME's top panel height (see setTopPanel). */
  private topPanel = 0;

  setTopPanel(px: number) {
    this.topPanel = Number.isFinite(px) && px > 0 ? px : 0;
  }

  /** Where the island's content starts: below the panel only while open. */
  private contentTop(): number {
    return State.mode === "expanded" ? this.topPanel : 0;
  }

  // ── Window collapse (hidden → tiny wake strip, zero polling) ────────────────

  private updateWindowCollapsed() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (State.mode === "hidden") {
      // Let the island finish folding, then shrink the window to it — to the
      // closed island, or to the wake strip when that shows nothing: from
      // there nothing polls the cursor at all.
      this.collapseTimer = window.setTimeout(() => {
        this.collapseTimer = null;
        if (State.mode !== "hidden") return;
        this.collapsed = true;
        this.sendCollapsedSize(true);
      }, 420);
    } else if (this.collapsed) {
      // Grow the window back before the island animates open.
      this.collapsed = false;
      this.collapsedTo = { w: 0, h: 0 };
      void Bridge.setCollapsed(false);
    }
  }

  /**
   * Mochi in the closed island now and then blinks or glances around, as he
   * does on a Mac without a notch: a few frames every few seconds, the loop
   * asleep in between. Nothing runs for the other closed islands.
   */
  private scheduleClosedLife() {
    if (this.closedLife != null) window.clearTimeout(this.closedLife);
    this.closedLife = null;
    if (State.mode !== "hidden" || closedIsland(State.settings.closedIsland) !== "mochi") {
      this.closedLook = { x: 0, y: 0 };
      return;
    }
    this.closedLife = window.setTimeout(() => {
      this.closedLife = null;
      if (State.mode !== "hidden" || State.paused) return this.scheduleClosedLife();
      if (Math.random() < 0.55) {
        this.engine.blink();
      } else {
        this.closedLook = { x: (Math.random() * 2 - 1) * 0.8, y: (Math.random() * 2 - 1) * 0.3 };
      }
      this.closedAwakeUntil = performance.now() + 700;
      this.ensureRunning();
      this.scheduleClosedLife();
    }, 2500 + Math.random() * 3500);
  }

  /** The pointer is on the folded window (Rust's `closed-hover`): the island wakes. */
  wakeFromClosed() {
    if (State.mode !== "hidden") return;
    Sound.resume();
    this.fsm.mouseEntered();
  }

  /** Tells Rust the folded window's size: the closed island's, or none (the strip). */
  private sendCollapsedSize(force = false) {
    const flat = this.closedShows ? { w: this.closedW, h: CLOSED_H } : { w: 0, h: 0 };
    // Standing up on a side edge: the window stands up with it.
    const size = this.upright && flat.w > 0 ? { w: flat.h, h: flat.w } : flat;
    if (!force && size.w === this.collapsedTo.w && size.h === this.collapsedTo.h) return;
    this.collapsedTo = size;
    if (size.w > 0) void Bridge.setCollapsed(true, size.w, size.h);
    else void Bridge.setCollapsed(true);
  }

  /**
   * What the closed island shows, redrawn when it changes (the minute, the
   * song, the plan): a new width animates the island and, once folded,
   * resizes the window to it.
   */
  private updateClosed() {
    const style = closedIsland(State.settings.closedIsland);
    const track = Spotify.state.track;
    const content: ClosedContent | null = State.mode === "hidden" || this.collapsed
      ? closedContent(style, {
        now: new Date(),
        locale: language(),
        planUsage: State.planUsage,
        music: State.spotifyPlaying && track ? { title: track.title, artist: track.artist } : null,
      })
      : null;
    const key = content ? `${style}|${content.text}|${content.dot ?? ""}|${content.note}` : style;
    const shown = State.mode === "hidden" && this.closedShows;
    this.closedEl.classList.toggle("on", shown && content != null);
    if (key === this.closedKey) return;
    this.closedKey = key;
    this.closedText.textContent = content?.text ?? "";
    this.closedEl.classList.toggle("note", content?.note === true);
    this.closedDot.style.display = content?.dot ? "" : "none";
    if (content?.dot) this.closedDot.style.background = content.dot;
    // Measured as drawn: the font and the language decide the width.
    const extras = (content?.dot ? 12 : 0) + (content?.note ? 16 : 0);
    // Standing up, the text runs down the island: its length is its height.
    const length = this.syncUpright() ? this.closedText.scrollHeight : this.closedText.scrollWidth;
    const w = closedWidth(content ? length : 0, extras);
    if (w !== this.closedW) {
      this.closedW = w;
      if (State.mode === "hidden") {
        this.animateGeometry(w < this.width.value);
        if (this.collapsed) this.sendCollapsedSize();
      }
    }
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  private wireInput() {
    // Folded, the window is only the closed island (or the wake strip): the
    // pointer coming onto it is all there is to hear, and it wakes the island.
    const wake = () => {
      Sound.resume();
      if (State.mode === "hidden") this.fsm.mouseEntered();
    };
    this.wakeStrip.addEventListener("mouseenter", wake);
    this.root.addEventListener("mouseover", () => {
      if (this.collapsed) wake();
    });

    this.islandEl.addEventListener("mousedown", (e) => {
      Sound.resume();
      State.lastActivity = performance.now();
      // A click makes a hover-opened island an ordinary open one.
      this.fsm.userInteracted();
      // A press on Mochi may become a drag out to the desktop.
      if (e.button === 0 && this.isBotHit(e.clientX, e.clientY)) {
        this.botPress = { x: e.clientX, y: e.clientY };
      }
      // Right-click on Mochi opens the wardrobe, and closes it again.
      if (e.button === 2 && this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        this.toggleWardrobe();
        return;
      }
      if (State.mode !== "expanded") {
        this.fsm.click();
        return;
      }
      if (this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        this.engine.slap();
      }
    });

    // No browser menu over Mochi: his right-click is the wardrobe. Everywhere
    // else (the chat field) the webview keeps its own menu.
    this.islandEl.addEventListener("contextmenu", (e) => {
      if (this.isBotHit(e.clientX, e.clientY)) e.preventDefault();
    });

    // Dragging Mochi out of the island puts him on the desktop.
    window.addEventListener("mousemove", (e) => {
      if (this.desktop.carrying) {
        this.desktop.carry(e.clientX, e.clientY);
        return;
      }
      const press = this.botPress;
      if (!press) return;
      if (!(e.buttons & 1)) {
        this.botPress = null;
        return;
      }
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= DRAG_THRESHOLD) return;
      this.botPress = null;
      if (!this.canDragOut()) return;
      this.cancelBotHover();
      this.desktop.pickUp(e.clientX, e.clientY);
    });
    window.addEventListener("mouseup", (e) => {
      this.botPress = null;
      if (this.desktop.carrying) this.desktop.carryEnd(e.clientX, e.clientY);
    });

    // Only keys typed into the island itself land here, never Escape typed in
    // a terminal — so it may fold a waiting card away, as Escape in the notch
    // does on macOS.
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && State.mode === "expanded") {
        if (State.pendingApproval) this.foldApproval();
        else if (!State.isPinned) this.collapse();
      }
      State.lastActivity = performance.now();
    });

    void onDragDrop((e) => this.onDragDrop(e));

    // Outside Tauri (plain browser) drive the cursor from DOM events so the
    // island can be inspected with `npm run dev`.
    if (!IS_TAURI) this.followPageCursor();
  }

  /**
   * Takes the cursor from the page's own mouse events instead of Rust's poll.
   * Used where the OS has no global cursor position (Wayland): the events only
   * fire while the pointer is over the island, so leaving the window is
   * reported as a cursor far away, which is what the poll would have said.
   */
  followPageCursor() {
    window.addEventListener("mousemove", (e) => this.onCursor(e.clientX, e.clientY));
    window.addEventListener("mouseout", (e) => {
      if (e.relatedTarget == null) this.onCursor(-10_000, -10_000);
    });
  }

  /**
   * Pointer on/off the island as the compositor sees it (Linux only). Null
   * until the first report, so a platform that never sends it is not gated.
   */
  private pointerInside: boolean | null = null;

  setPointerInside(inside: boolean) {
    this.pointerInside = inside;
  }

  /**
   * The pointer anywhere on screen (Linux on X11). Once it is known, it is the
   * only source: over GNOME's top panel the page hears no mouse events at all,
   * and the pointer watch's "left" would close an island the pointer is still on.
   */
  onGlobalCursor(x: number, y: number) {
    this.globalCursor = true;
    this.followUntil = performance.now() + 600;
    this.onCursor(x, y, true);
  }

  /** The cursor is known anywhere on screen: the closed Mochi follows it too. */
  private globalCursor = false;
  private followUntil = 0;

  /** Cursor in window-logical coordinates. */
  onCursor(x: number, y: number, global = false) {
    if (!global && this.globalCursor) return;
    // WebKitGTK can deliver a mousemove after the pointer has left the layer
    // surface; trusting it re-enters the island and the auto-close never runs.
    if (!global && this.pointerInside === false) {
      x = -10_000;
      y = -10_000;
    }
    State.mouse = { x, y };
    const rect = this.islandRect();
    State.mouseInIsland = { x: x - rect.x, y: y - rect.y };

    // Windows sends no cursor position with an OLE drag, so the drop sequence is
    // fed from the Win32 cursor poll instead — it runs throughout the drag.
    if (UploadSeq.isActive && !UploadSeq.dropped) {
      UploadSeq.updateCursor(State.mouseInIsland.x, State.mouseInIsland.y);
      this.updateDropTarget(State.mouseInIsland.x, State.mouseInIsland.y);
    }

    const inIsland =
      x >= rect.x - HIT_MARGIN && x <= rect.x + rect.w + HIT_MARGIN &&
      y >= -HIT_MARGIN && y <= rect.y + rect.h + HIT_MARGIN;

    // Recorded before the state machine hears of it: a transition it makes
    // right away (open on hover) reads where the pointer is, and must not see
    // the pointer as still outside.
    const wasIn = this.wasInIsland;
    this.wasInIsland = inIsland;
    if (inIsland && !wasIn) {
      if (this.fsm.state === "coucou") this.greeting.hover();
      this.fsm.mouseEntered();
    }
    if (!inIsland && wasIn) {
      this.fsm.mouseLeft();
    }

    // Bot hover → love
    const overBot = State.mode === "expanded" && State.stateOverride == null && this.isBotHit(x, y);
    if (overBot && !this.botHovering) this.botHoverIn(x, y);
    if (!overBot && this.botHovering) this.cancelBotHover();
    this.botHovering = overBot;
    if (this.botHovering) {
      const d = Math.hypot(x - this.botHoverStart.x, y - this.botHoverStart.y);
      if (d > 40) {
        this.botHoverStart = { x, y };
        this.scheduleLove();
      }
    }

    this.ensureRunning();
  }

  /** The greeting and the drop sequence draw a Mochi of their own: not that one. */
  private canDragOut(): boolean {
    if (State.mode === "hidden" || !this.desktop.canPickUp()) return false;
    return !(State.mode === "expanded" && (State.view === "greeting" || this.uploadActive));
  }

  private isBotHit(x: number, y: number): boolean {
    // Out on the desktop, the island's Mochi is invisible: nothing to hit.
    if (State.mochiOnDesktop || this.leaping) return false;
    const rect = this.islandRect();
    const cx = rect.x + this.botCx.value;
    const cy = rect.y + this.botCy.value;
    const radius = this.botSize.value / 2;
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
  }

  private botHoverIn(x: number, y: number) {
    if (performance.now() / 1000 - this.lastLoveTime < 6) return;
    this.botHoverStart = { x, y };
    this.engine.blink();
    this.engine.tgEs = 1.08;
    Sound.play("hover");
    this.scheduleLove();
  }

  private scheduleLove() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = window.setTimeout(() => {
      this.botHoverTimer = null;
      if (!this.botHovering || State.stateOverride != null) return;
      if (performance.now() / 1000 - this.lastLoveTime < 6) return;
      this.lastLoveTime = performance.now() / 1000;
      this.engine.triggerEmote("love");
      Sound.play("love");
    }, 1900);
  }

  private cancelBotHover() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = null;
    this.engine.tgEs = 1;
  }

  /** Three slaps → dizzy + confused view for 3.3 s, then back. */
  handleDizzy() {
    this.prevViewBeforeConfused = State.view;
    State.stateOverride = "dizzy";
    this.engine.setState("dizzy");
    Sound.play("dizzy");
    this.alert("confused");
    if (this.confusedRecovery != null) window.clearTimeout(this.confusedRecovery);
    this.confusedRecovery = window.setTimeout(() => {
      this.confusedRecovery = null;
      State.stateOverride = null;
      this.engine.setState(State.effectiveState);
      if (State.view === "confused") {
        const fallback = State.defaultView();
        this.setView(this.prevViewBeforeConfused === "confused" ? fallback : this.prevViewBeforeConfused);
      }
      this.engine.triggerEmote("happy");
    }, 3300);
  }

  // ── Frame loop ──────────────────────────────────────────────────────────────

  ensureRunning() {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
  }

  private frame = (nowMs: number) => {
    const dt = Math.min(0.05, (nowMs - this.lastFrame) / 1000);
    this.lastFrame = nowMs;

    this.width.step(dt, nowMs);
    this.height.step(dt, nowMs);
    this.radius.step(dt, nowMs);
    this.applyGeometry();

    if (this.dirty) {
      this.dirty = false;
      this.syncDom();
    }

    this.updateBotTargets();
    this.botCx.step(dt);
    this.botCy.step(dt);
    this.botSize.step(dt);

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    if (greetingActive) {
      const gctx = this.greetingCanvas.getContext("2d");
      if (gctx) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (this.greetingCanvas.width !== Math.round(EXPANDED_W * dpr)) {
          this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
          this.greetingCanvas.height = Math.round(150 * dpr);
        }
        gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // Narrower on a side: its card fits the island (core/position.ts SIDE_WIDTHS).
        this.greeting.side = isSideEdge(this.shownEdge);
        this.greeting.width = sideCardWidth(this.shownEdge, "expanded", "greeting", EXPANDED_W);
        this.greeting.draw(gctx);
      }
    } else {
      // Kept running even while the drop canvas is up, so the island's own Mochi
      // is already in the right place the moment the canvas fades out.
      this.drawBot(dt);
    }

    const uploadActive = this.uploadActive;
    // A file over the drop card: the sessions it could go to, on the right.
    const listing = uploadActive && State.view === "upload" && State.fileDragOver && !UploadSeq.dropped;
    this.sessionDrop.sync(listing);
    this.uploadCanvas.textRight = listing && dropTargets(State.tasks).length > 0 ? DROP_TEXT_RIGHT_WITH_LIST : this.uploadCanvas.defaultTextRight;
    if (uploadActive) this.uploadCanvas.draw(UploadSeq.frame(), nowMs / 1000);
    this.uploadCanvas.el.classList.toggle("on", uploadActive);
    this.viewsEl.classList.toggle("hidden-by-upload", uploadActive);

    tickMiniBots(dt);
    // A ticker scroll that loses its frames freezes mid-way, rows overlapping.
    const viewAnimating = this.views.get(State.view)?.tick?.(nowMs) === true;
    if (UploadSeq.isActive) this.stepSequence();
    this.updateCountdown(nowMs);

    // Nothing is drawn while the island is hidden, so nothing may keep the loop
    // alive either. This used to read `... || this.engine.busy || State.mode !==
    // "hidden"`, and engine.busy is permanently true for any state with a
    // looping animation — breathing, ratelimit sweat, sleeping z's, the search
    // sweep — so a hidden island went on burning frames in exactly the states it
    // spends most of its life in. Geometry still has to finish retracting.
    const settling =
      this.width.animating || this.height.animating || this.radius.animating;
    const botMoving = !this.botCx.settled || !this.botCy.settled || !this.botSize.settled;
    // Closed, only the folding — and Mochi reaching his place in the closed island.
    // A cursor that just moved off the island (Linux on X11): a few frames more,
    // so the eyes glide to it instead of jumping one frame per mouse move.
    const following = nowMs < this.followUntil;
    const busy = State.mode === "hidden"
      // Mochi always finishes shrinking: stopped half-way, whatever the closed
      // island shows, he stayed big over the closed island.
      ? settling || following || botMoving ||
        (closedIsland(State.settings.closedIsland) === "mochi" && nowMs < this.closedAwakeUntil)
      : settling ||
        !this.botCx.settled || !this.botCy.settled || !this.botSize.settled ||
        greetingActive || this.engine.busy || UploadSeq.isActive || viewAnimating || following;

    if (busy) {
      requestAnimationFrame(this.frame);
    } else {
      this.running = false;
      Sound.idle();
    }
  };

  private updateBotTargets() {
    // In the column the left card is where it is at the top: so is Mochi.
    const islandH = this.sideColumn ? VIEW_LAYOUTS[State.view].height : this.upright ? this.width.value : this.height.value;
    let p = botPosition(State.mode, State.view, islandH, State.uploadProgress);
    // Standing up, he is at the top of the island instead of its left.
    if (this.upright) p = { ...p, cx: p.cy, cy: p.cx };
    // The closed island with Mochi in it, as on a Mac without a notch.
    if (State.mode === "hidden" && closedIsland(State.settings.closedIsland) === "mochi") {
      p = { cx: this.width.value / 2, cy: this.height.value / 2, diameter: CLOSED_BOT_D, opacity: 1 };
    }
    // Under GNOME's panel there is no notch to hide the top of his head: sized
    // for the Mac's notch, he showed cut flat at the screen edge. Whole here.
    if (State.mode === "compact" && this.topPanel > 0) {
      p = { ...p, diameter: COMPACT_BOT_D_PANEL };
    }
    this.botCx.target = p.cx;
    this.botCy.target = p.cy;
    this.botSize.target = p.diameter / 0.6;

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    // The drop canvas draws its own Mochi; two of them would overlap. Out on the
    // desktop, he isn't here at all.
    const away = State.mochiOnDesktop || this.leaping;
    this.botShown = p.opacity > 0 && !greetingActive && !this.uploadActive && !State.mochiOnDesktop;
    const visible = this.botShown && !away;
    this.botCanvas.style.opacity = visible ? "1" : "0";

    if (State.mode === "expanded" && State.view !== "uploading" && !greetingActive && !this.uploadActive && !away) {
      const d = p.diameter;
      const color = glowColor(State.effectiveState, this.engine.outfit); // a skin gives its own
      this.botGlow.style.display = "block";
      this.botGlow.style.width = `${d * 2.2}px`;
      this.botGlow.style.height = `${d * 2.2}px`;
      this.botGlow.style.left = `${this.botCx.value - d * 1.1}px`;
      this.botGlow.style.top = `${this.botCy.value - d * 1.1}px`;
      this.botGlow.style.background = `radial-gradient(circle, ${color} 0%, transparent 62%)`;
      this.botGlow.style.opacity = String(botGlowOpacity(State.effectiveState));
    } else {
      this.botGlow.style.display = "none";
    }
  }

  private drawBot(dt: number) {
    const size = this.botSize.value;
    const w = Math.max(1, Math.round(size));
    const hCss = w + BOT_OVERHANG;
    const wCss = w + BOT_SIDE * 2;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // The bitmap only ever grows (to the biggest Mochi yet, at least
    // BOT_CANVAS_MIN), and Mochi is drawn centred in it. Resized every frame of
    // a shrink, WebKitGTK kept the bigger old bitmap on screen: a frozen second
    // Mochi over the closed island. Also drawn at the current ratio, so a
    // bitmap sized for another monitor's would show Mochi too big and cut.
    if (w > this.canvasPx || this.canvasDpr !== dpr) {
      this.canvasPx = Math.max(w, BOT_CANVAS_MIN, this.canvasDpr === dpr ? this.canvasPx : 0);
      this.canvasDpr = dpr;
      const fw = this.canvasPx + BOT_SIDE * 2;
      const fh = this.canvasPx + BOT_OVERHANG;
      this.botCanvas.width = Math.round(fw * dpr);
      this.botCanvas.height = Math.round(fh * dpr);
      this.botCanvas.style.width = `${fw}px`;
      this.botCanvas.style.height = `${fh}px`;
    }
    const fw = this.canvasPx + BOT_SIDE * 2;
    const fh = this.canvasPx + BOT_OVERHANG;
    const ox = (fw - wCss) / 2;
    const oy = (fh - hCss) / 2;
    this.botCanvas.style.left = `${this.botCx.value - fw / 2}px`;
    this.botCanvas.style.top = `${this.botCy.value - BOT_OVERHANG / 2 - fh / 2}px`;

    const ctx = this.botCanvas.getContext("2d");
    if (!ctx) return;

    const focus = State.focusTask;
    // A new Coucou waits: over an idle or sleeping Mochi, the blue and the arrow
    // badge (whats-new.ts). Anything Mochi has to say comes first.
    this.engine.setUpdateHint(this.updateHintOn() ? UPDATE_BLUE_RGB : null);
    // While a plan card is open Mochi wears the plan's colour, like its pill.
    this.engine.bodyColor = planCardOpen()
      ? hexToRGB(openPlanColor())
      : this.engine.showsUpdateHint
        ? UPDATE_BLUE_RGB
        : focus?.isIntegration
          ? hexToRGB(focus.color)
          : null;
    this.engine.particleOverhang = BOT_OVERHANG;
    this.engine.lookX = this.lookX();
    this.engine.lookY = this.lookY();
    if (this.engine.morph > 0.3) {
      this.engine.slotHTarget = State.fileDragOver ? 0.2 : 0;
    } else {
      this.engine.slotHTarget = 0;
      if (this.engine.morph < 0.05) {
        this.engine.slotH = 0;
        this.engine.slotHVel = 0;
      }
    }
    // Only the main Mochi is dressed — the one of the main tool's pill (Settings →
    // Active pills): a focused integration pill shows its own colours, unless
    // the wardrobe is open (BotCanvasView.showOutfit, macOS).
    // In the wardrobe the hovered outfit swaps in at once, without the drop-in.
    const inWardrobe = State.mode === "expanded" && State.view === "wardrobe";
    const mainFocused = State.focusId == null || State.focusId === State.mainPillId;
    const showOutfit = mainFocused || State.mode !== "expanded" || inWardrobe;
    const outfit = State.wardrobePreview ?? this.seasons.get(parseOutfit(State.settings.mochiOutfit));
    this.engine.setOutfit(showOutfit ? outfit : "none", !inWardrobe);
    // Dances while music plays: always in the compact island, expanded only on
    // the music pill's card (BotCanvasView, macOS). Asked every frame.
    this.engine.setDancing(
      islandDances({
        music: State.spotifyPlaying,
        state: State.effectiveState,
        mode: State.mode,
        view: State.view,
        focusId: State.focusTask?.id,
      }) || yandexIslandDances({
        music: State.yandexMusicPlaying,
        state: State.effectiveState,
        mode: State.mode,
        view: State.view,
        focusId: State.focusTask?.id,
      }),
    );

    this.engine.update(dt);
    // Cleared in device pixels, the whole canvas. At a fractional scale (150 %)
    // the canvas is a whole number of pixels but `hCss * dpr` is not: clearing
    // in CSS units left the last row half-cleared, and whatever once passed
    // through it (a hat in a roll) piled up there into a coloured bar.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.botCanvas.width, this.botCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, (ox + BOT_SIDE) * dpr, oy * dpr);
    ctx.save();
    this.engine.applyDance(ctx, w, hCss);
    this.engine.draw(ctx, w, hCss);
    ctx.restore();
  }

  /** BotCanvasView.lookX / lookY — tanh of the distance to the bot. */
  private lookX(): number {
    // In the closed island the cursor isn't followed: he looks around by himself.
    if (State.mode === "hidden" && !this.globalCursor) return this.closedLook.x;
    const rect = this.islandRect();
    const botScreenX = rect.x + this.botCx.value;
    return Math.tanh((State.mouse.x - botScreenX) / 260);
  }

  private lookY(): number {
    if (State.mode === "hidden" && !this.globalCursor) return this.closedLook.y;
    // In window coordinates: at the bottom of the screen the island is not at the window's top.
    return -Math.tanh((State.mouse.y - (this.islandRect().y + this.botCy.value)) / 200);
  }

  private updateCountdown(nowMs: number) {
    // The state machine's own deadline, so the bar follows an auto-close delay
    // edited while the countdown runs.
    const dueAt = this.fsm.homeCollapseDueAt;
    if (State.mode !== "expanded" || State.isPinned || dueAt == null) {
      this.countdown.style.width = "0px";
      return;
    }
    const autoClose = this.fsm.homeToPetitDelay;
    const windowS = Math.min(10, autoClose * 0.6);
    const remaining = (dueAt - nowMs) / 1000;
    this.countdown.style.width =
      remaining < windowS ? `${Math.max(0, clamp(remaining / windowS, 0, 1) * 160)}px` : "0px";
  }

  // ── DOM sync ────────────────────────────────────────────────────────────────

  private syncDom() {
    const expanded = State.mode === "expanded";
    const greetingActive = expanded && State.view === "greeting";

    const live = expanded && !greetingActive;
    this.contentEl.style.opacity = live ? "1" : "0";
    // While the drop sequence owns the body its buttons are painted on the canvas
    // underneath, so only the header may keep taking clicks up here.
    this.contentEl.style.pointerEvents = live && !this.uploadActive ? "auto" : "none";
    this.header.el.style.pointerEvents = live ? "auto" : "none";
    this.greetingCanvas.style.display = greetingActive ? "block" : "none";

    // Leaving the greeting, however it ends, lets its sound fade out.
    if (this.greetingShown && !greetingActive) this.greeting.leave();
    this.greetingShown = greetingActive;
    // A wardrobe try-on never outlives the wardrobe.
    if (State.wardrobePreview && !(expanded && State.view === "wardrobe")) State.wardrobePreview = null;

    this.header.sync();
    for (const [name, view] of this.views) {
      const on = name === State.view;
      view.el.classList.toggle("on", on);
      if (on) view.sync();
    }

    // The chat and the launch card are the views with a text field, so they
    // are the only time the island is allowed to take keyboard focus.
    if (this.lastSyncedView !== State.view) {
      const wasChat = this.lastSyncedView != null && TYPING_VIEWS.has(this.lastSyncedView);
      this.lastSyncedView = State.view;
      if (TYPING_VIEWS.has(State.view)) {
        const view = State.view;
        void Bridge.focusWindow(true);
        window.setTimeout(() => this.views.get(view)?.focus?.(), 120);
      } else if (wasChat) {
        void Bridge.focusWindow(false);
      }
    }

    // Compact mini grid
    const showGrid = State.mode === "compact";
    this.miniGrid.style.opacity = showGrid ? "1" : "0";
    if (showGrid) {
      const others = State.otherTasks.slice(0, 4);
      const key = others.map((t) => t.id).join("|");
      if (this.miniGrid.dataset.key !== key) {
        this.miniGrid.dataset.key = key;
        this.miniGrid.replaceChildren();
        for (const t of others) {
          this.miniGrid.append(createMiniBot(t, 13));
        }
        pruneMiniBots();
      }
    }

    // Compact Claude plan indicator
    const showPlan = claudeCompactPillVisible();
    this.compactPlan.style.opacity = showPlan ? "1" : "0";
    this.compactPlan.style.pointerEvents = showPlan ? "auto" : "none";
    if (showPlan) {
      const others = State.otherTasks.slice(0, 4);
      const offset = `${others.length > 0 ? PLAN_INSET_WITH_DOTS : PLAN_INSET}px`;
      this.compactPlan.style.right = this.upright ? "" : offset;
      this.compactPlan.style.bottom = this.upright ? offset : "";
      const pct = dominantPct(State.planUsage);
      const color = planColor(pct);
      this.compactPlan.style.setProperty("--plan", color);
      this.compactPlanLabel.textContent = pct != null ? `${Math.round(pct)}%` : "—";
    }
    this.placeUprightClock(showPlan);
    // Lying down, the clock ends where the plan pill starts.
    this.clockEl.style.right = showPlan && !this.upright
      ? `${parseFloat(this.compactPlan.style.right) + this.compactPlan.offsetWidth + 8}px`
      : "";

    this.updateClock();

    syncMiniBotStates(State.tasks);
    this.engine.setState(State.effectiveState);

    this.refitSide();
  }

  /**
   * On a side edge the island's height follows what its view holds once drawn:
   * the overview's column a pill or a row more, the empty chat its first
   * message, a file's chip or the model picker.
   */
  private refitSide() {
    const column = this.sideColumn && this.islandEl.classList.contains("side");
    const chat = State.mode === "expanded" && State.view === "prompt" && isSideEdge(this.shownEdge);
    if (!column && !chat) {
      this.sideFitH = 0;
      return;
    }
    const h = column ? this.measureSideColumn() : this.cardHeight(this.shownEdge, this.flatSize().h);
    if (Math.abs(h - this.sideFitH) <= 1) return;
    this.sideFitH = h;
    if (column) this.sideH = h;
    this.animateGeometry(h < this.height.value);
  }

  /**
   * Standing up on a side edge, the clock runs down the middle of the island:
   * between Mochi at the top and what sits at the bottom (the agent dots, the
   * plan gauge), centred in the room they leave.
   */
  private placeUprightClock(plan: boolean) {
    if (!this.upright) {
      this.clockEl.style.top = "";
      this.clockEl.style.bottom = "";
      return;
    }
    const others = State.otherTasks.length > 0;
    let bottom = others ? UPRIGHT_CLOCK.bottomDots : UPRIGHT_CLOCK.bottom;
    if (plan) {
      bottom = (others ? PLAN_INSET_WITH_DOTS : PLAN_INSET) + this.compactPlan.offsetHeight + UPRIGHT_CLOCK.gap;
    }
    this.clockEl.style.top = `${UPRIGHT_CLOCK.top}px`;
    this.clockEl.style.bottom = `${bottom}px`;
  }

  /** The clock sits in the middle of the compact island, where the notch is on a Mac. */
  private updateClock() {
    this.updateClosed();
    const on = State.mode === "compact" && State.settings.showClock;
    this.clockEl.style.opacity = on ? "1" : "0";
    if (!on) return;
    const now = new Date();
    const date = now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
    const time = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const text = `${date}  ${time}`;
    if (this.clockEl.textContent !== text) this.clockEl.textContent = text;
  }

  /** Applies settings coming from Rust at boot. */
  applySettings() {
    // The wake strip and the countdown follow the island's edge (style.css).
    // During Mochi's leap the island stays on its old edge, folded away, until
    // Rust says it can come out of the new one (edgeJump).
    const edge = islandEdge(State.settings.islandPosition);
    if (this.edgeJump == null && edge !== this.shownEdge) {
      const first = document.documentElement.dataset.edge == null;
      this.showEdge(edge);
      // Without the leap (Mochi out on the desktop): the island glides inside
      // its window while Rust glides the window, on the same curve. Not at boot.
      if (!first) this.glideToEdge();
    }
    this.applyGeometry();
    // The closed island may have changed: what it shows, or whether it shows.
    this.closedKey = "";
    this.updateClosed();
    if (State.mode === "hidden") {
      this.animateGeometry(true);
      // Forced: on another edge the closed island may stand the other way.
      if (this.collapsed) this.sendCollapsedSize(true);
    } else {
      // Standing up or lying down, on another edge.
      this.animateGeometry(false);
    }
    this.scheduleClosedLife();
    Sound.setEnabled(State.settings.soundEnabled);
    Sound.setVolume(State.settings.soundVolume);
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    State.notify();
    // ponytail: one timer for the life of the window; a minute is the clock's finest tick.
    this.clockTimer ??= window.setInterval(() => this.updateClock(), 10_000);
  }

  get panelSize() {
    return { w: PANEL_W, h: PANEL_H };
  }

  get chatHeight() {
    return chatPromptHeight(State.chatHistory.length);
  }
}
