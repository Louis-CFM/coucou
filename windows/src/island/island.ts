// The island: DOM shell, sizing animation, Mochi placement, mouse handling.
// Mirrors IslandRootView.swift + IslandWindowController.swift.

import { Tracked, Spring, clamp } from "../core/anim";
import { Bridge, IS_TAURI, onDragDrop, onEvent, type DragDropPayload } from "../core/bridge";
import {
  CLOSED_BALANCED_W,
  CLOSED_ISLAND_H,
  CLOSED_MULTILINE_CORNER,
  MINIMAL_TUCK_H,
  MINIMAL_TUCK_R,
  MINIMAL_TUCK_W,
  computeClosedBounds,
  computeClosedBoxSize,
  computeSafeCollapsedWindowSize,
  guardVisibleIslandGeometry,
  resolveSmartTuckedState,
  closedContent,
  closedIsland,
  type ClosedBounds,
  type ClosedContent,
} from "../core/closed";
import {
  EXPANDED_CORNER, EXPANDED_W, NOTCH_H, NOTCH_W, PANEL_H, PANEL_W,
  ROUNDED_CORNER, VIEW_LAYOUTS, botGlowOpacity, botPosition, chatPromptHeight,
  islandSize,
  QUESTION_PICKER_H,
  type BotEmoteName, type IslandMode, type IslandViewName,
} from "../core/layout";
import { Sound } from "../core/sound";
import { State, resolveNotchScale, resolveNotchStyle, resolveShowBattery, resolveShowBatteryPercentage, type AgentTask, type NotchStyle, type Settings } from "../core/state";
import { needsCompanionOnboarding, normalizeCompanionName } from "../core/companion-identity";
import { createBatteryElement, updateBatteryElement, BatteryMonitor, type BatteryState } from "../islandcn";
import { SPOTIFY_ID, Spotify, islandDances } from "../core/spotify";
import { YANDEX_MUSIC_ID, yandexIslandDances } from "../core/yandex-music";
import { WHATSAPP_ID } from "../core/whatsapp";
import { BotEngine, hexToRGB } from "../mochi/engine";
import { Greeting } from "../mochi/greeting";
import { GlobalWorkStreak } from "../mochi/work-streak";
import { syncMiniBotStates, tickMiniBots } from "../mochi/minibots";
import { SeasonCache, parseOutfit } from "../mochi/wardrobe";
import { glowColor } from "../mochi/skin-outfits";
import { UploadCanvas } from "../upload/canvas";
import { USC, UploadSeq, uploadProgressCurve } from "../upload/sequence";
import { language, t, tl } from "../i18n/i18n";
import { closePlanCard, openPlanColor, planCardOpen } from "../views/usage";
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
import { CoucoudoroController } from "../core/coucoudoro";
import { COUCOUDORO_BLUE, COUCOUDORO_MINT, COUCOUDORO_AMBER } from "../views/coucoudoro";
import { GlobalNotifications } from "../core/notifications";
import { GlobalWelcomeMessages } from "../core/welcome";
import { ContextIntelligence } from "../companion/context";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";
import { ActivityDispatcherHost } from "../components/islandcn/activity-dispatcher";
import { subscribeActiveTransfer } from "../components/islandcn/transfer-adapter";
import { subscribeActiveCall, type ActiveCall, setActiveCall } from "../components/islandcn/call-adapter";
import { isCallNotification } from "../core/whatsapp";
import { AvatarLifecycleManager } from "../mochi/avatar-lifecycle";
import {
  PresentationTransitionTracker,
  computeBorderRadii,
  computePanelSpaceRect,
  isPanelViewportExpanded,
  isPointInHoverEnvelope,
  isViewportReadyForTarget,
  validatePresentationGeometry,
  type WindowEnvelopeState,
} from "../core/island-presentation";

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
/** Mochi in the compact island under GNOME's panel: small enough to show whole. */
const COMPACT_BOT_D_PANEL = 13;

/** The views with a text field: the island takes the keyboard while one is on. */
const TYPING_VIEWS: ReadonlySet<IslandViewName> = new Set(["prompt", "launch", "fileshelf", "onboarding"]);

/** The three views the drop sequence owns; leaving them stops the engine. */
const UPLOAD_VIEWS: ReadonlySet<IslandViewName> = new Set(["upload", "uploading", "choose"]);

/** Seconds between the drop and the moment the progress bar starts filling. */
const PRE_PROGRESS = USC.T_PROG_START - USC.T_DROP;

const modeOrder = (m: IslandMode) => (m === "hidden" ? 0 : m === "compact" ? 1 : 2);

export class Island {
  readonly fsm = new IslandStateMachine();
  /** Mochi on the desktop: his life cycle and the drag out of the island. */
  readonly desktop: DesktopLink;
  /** Resilient lifecycle manager and health monitor for interactive avatar. */
  readonly avatarLifecycle = new AvatarLifecycleManager();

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
  private closedGroup!: HTMLElement;
  private closedBotSlot!: HTMLElement;
  private closedIcon!: HTMLElement;
  private closedDot!: HTMLElement;
  private closedText!: HTMLElement;
  private closedMeasureHost!: HTMLElement;
  private closedMeasureEl!: HTMLElement;
  private closedMeasureGroup!: HTMLElement;
  private closedMeasureBotSlot!: HTMLElement;
  private closedMeasureIcon!: HTMLElement;
  private closedMeasureDot!: HTMLElement;
  private closedMeasureText!: HTMLElement;
  private batteryEl!: HTMLElement;
  private closedKey = "";
  private lastWelcomeSig = "";
  /** Authoritative CSS dimensions of the closed/banner island (final rendered CSS px). */
  private closedW = CLOSED_BALANCED_W;
  private closedH = CLOSED_ISLAND_H;
  private closedMultiline = false;
  /** Monotonic layout generation to discard stale asynchronous re-measurements. */
  private closedLayoutGen = 0;
  private closedMeasureRaf: number | null = null;
  private closedResizeObserver: ResizeObserver | null = null;
  private fontLoadHandler: (() => void) | null = null;
  private destroyed = false;
  private disposers: Array<() => void> = [];
  private unhoverTuckTimer: number | null = null;
  /** Mochi's little life in the closed island: where he looks, and until when
   *  the loop runs for what he is doing (a blink, a glance). */
  private closedLook = { x: 0, y: 0 };
  private closedAwakeUntil = 0;
  private closedLife: number | null = null;
  /** The size the window was last folded to, so a new one is only sent on a change. */
  private collapsedTo = { w: 0, h: 0 };
  private countdown!: HTMLElement;
  private compactTimer!: HTMLElement;
  private compactTimerDot!: HTMLElement;
  private compactTimerLabel!: HTMLElement;
  private compactPlan!: HTMLElement;
  private compactPlanDot!: HTMLElement;
  private compactPlanLabel!: HTMLElement;
  private tuckEl!: HTMLElement;
  private wakeStrip!: HTMLElement;
  private measureCtx: CanvasRenderingContext2D | null = null;

  private header!: ViewHost;
  /** What the cards' buttons do, for answers given in Mochi's room. */
  private cardActions!: ViewActions;
  private views!: Map<IslandViewName, ViewHost>;
  private uploadCanvas!: UploadCanvas;
  /** The sessions listed on the drop card while a file is over it. */
  private sessionDrop!: SessionDropList;
  private activityHostEl!: HTMLElement;
  private reactRoot: Root | null = null;
  private transferActive = false;
  private callActive = false;
  private currentCall: ActiveCall | null = null;

  private get activityActive(): boolean {
    return this.callActive || this.transferActive;
  }

  private width = new Tracked(NOTCH_W);
  private height = new Tracked(0);
  private radius = new Tracked(ROUNDED_CORNER);
  private topOffset = new Tracked(resolveNotchStyle(State.settings) === "island" ? 10 : 0);
  private topRadius = new Tracked(resolveNotchStyle(State.settings) === "island" ? 999 : 0);
  private prevNotchStyle?: NotchStyle;
  private prevVisibility?: string;
  private prevSmartNotch?: boolean;
  private prevNotchScale?: number;
  private prevClosedIsland?: string;
  private prevShowBattery?: boolean;
  private prevShowBatteryPct?: boolean;
  private prevOutfit?: string;
  private morphTimer: number | null = null;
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
  private canvasH = 0;
  /** The pixel ratio Mochi's bitmap was sized for: it changes with the monitor. */
  private canvasDpr = 0;

  /** Deterministic startup state machine: boot -> greeting -> transition -> operational */
  private startupPhase: "boot" | "greeting" | "transition" | "operational" = "boot";

  // Rust starts the window at full size so the launch greeting has room.
  private collapsed = false;
  private windowEnvelope: WindowEnvelopeState = "expanded";
  private transitionTracker = new PresentationTransitionTracker();
  private hoverWakeTimer: number | null = null;
  private lastHoverEnterAt = 0;
  private lastDiagnosticKey = "";
  private resizeHandler: (() => void) | null = null;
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
  onOnboardingComplete: (() => void) | null = null;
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
    this.updateClosed();
    this.wireFsm();
    this.wireInput();
    this.engine.onDizzy = () => this.handleDizzy();
    this.greeting.onComplete = () => {
      if (needsCompanionOnboarding(State.settings)) {
        this.startupPhase = "transition";
        this.enterOnboarding(true);
        return;
      }
      this.finishGreetingToOperational();
    };
    this.disposers.push(
      State.subscribe(() => {
        this.dirty = true;
        this.ensureRunning();
      }),
    );
  }

  /** True while the first-launch companion naming experience owns the notch. */
  private get onboardingActive(): boolean {
    return State.mode === "expanded" && State.view === "onboarding";
  }

  private finishGreetingToOperational(skipFsmComplete = false) {
    this.startupPhase = "transition";
    if (!skipFsmComplete) this.fsm.greetComplete();
    this.onGreetingDone?.();
    window.setTimeout(() => {
      if (this.destroyed) return;
      this.startupPhase = "operational";
      if (State.mode === "hidden") {
        this.collapsed = true;
        this.windowEnvelope = "collapsed";
        this.sendCollapsedSize(true);
      } else if (
        this.isSmartTucked &&
        State.mode === "compact" &&
        !this.wasInIsland &&
        !this.fsm.pinned &&
        !this.activityActive
      ) {
        this.fsm.forceHidden();
      }
    }, 900);
  }

  enterOnboarding(fromGreeting = false) {
    this.expandNativeEnvelope();
    closePlanCard();
    this.fsm.pinned = true;
    this.fsm.cancelTimers();
    if (fromGreeting) {
      // Anchor Mochi at the greeting canvas center so he springs smoothly left into the card.
      this.greetingShown = false;
      this.greeting.leave();
      this.botCx.set(320);
      this.botCy.set(90);
      this.botSize.set(58 / 0.6);
    }
    this.fsm.forceHome();
    State.isPinned = true;
    State.view = "onboarding";
    State.lastActivity = performance.now();
    if (State.mode !== "expanded") {
      this.setMode("expanded");
    } else {
      this.animateGeometry(false);
    }
    this.updateBotTargets();
    this.ensureRunning();
    this.dirty = true;
    this.syncDom();
  }

  async completeOnboarding(chosenName: string, skipped = false) {
    const resolved = normalizeCompanionName(chosenName);
    const nextSettings: Settings = {
      ...State.settings,
      companionName: resolved,
      companionSetupCompleted: true,
    };
    await Bridge.saveSettings(nextSettings);
    State.settings = nextSettings;

    GlobalWelcomeMessages.invalidateForCompanionRename();
    State.isPinned = false;
    this.fsm.pinned = false;
    this.startupPhase = "operational";

    Sound.play("approve");
    this.engine.triggerEmote("happy");

    if (State.pendingApproval) {
      const approvalView = State.pendingApproval.questions ? "question" : "approval";
      this.setView(approvalView);
      State.notify();
      this.onOnboardingComplete?.();
      return;
    }

    State.view = State.defaultView();
    GlobalWelcomeMessages.triggerOnboardingWelcome(resolved, skipped);
    this.fsm.forceHidden();
    this.updateClosed();
    this.updateBotTargets();
    this.animateGeometry(true);
    this.dirty = true;
    this.syncDom();
    this.ensureRunning();
    this.onOnboardingComplete?.();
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
        this.animateGeometry();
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
        if (State.settings.soundEnabled) Sound.play("pop");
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
        Sound.play("blip");
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      openSettingsWindow: (page?: string) => {
        Sound.play("blip");
        void Bridge.openSettingsWindow(page);
        this.fsm.forceHidden();
      },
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
      completeOnboarding: (chosenName, skipped) => this.completeOnboarding(chosenName, skipped),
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
    this.closedBotSlot = h("span", { class: "bot-slot" });
    this.closedIcon = h("span", { class: "notif-icon" });
    this.closedDot = h("span", { class: "dot" });
    this.closedText = h("span", { class: "text" });
    this.closedGroup = h("div", { class: "closed-group" }, this.closedBotSlot, this.closedIcon, this.closedDot, this.closedText);
    this.closedEl = h("div", { id: "island-closed" }, this.closedGroup);

    // Offscreen CSS-matched probe for race-free closed/banner measurement without animating-width feedback loops.
    this.closedMeasureBotSlot = h("span", { class: "bot-slot" });
    this.closedMeasureIcon = h("span", { class: "notif-icon" });
    this.closedMeasureDot = h("span", { class: "dot" });
    this.closedMeasureText = h("span", { class: "text" });
    this.closedMeasureGroup = h(
      "div",
      { class: "closed-group" },
      this.closedMeasureBotSlot,
      this.closedMeasureIcon,
      this.closedMeasureDot,
      this.closedMeasureText,
    );
    this.closedMeasureEl = h("div", { id: "island-closed-measure", class: "closed-measure-box" }, this.closedMeasureGroup);
    this.closedMeasureHost = h("div", { id: "island-closed-measure-host", class: "closed-measure-host" }, this.closedMeasureEl);
    this.batteryEl = createBatteryElement(BatteryMonitor.getState(), this.effectiveShowBatteryPercentage());
    const tuckPill = h("span", { class: "tuck-pill", "aria-hidden": "true" });
    this.tuckEl = h("div", { id: "island-tuck" }, tuckPill);
    this.botGlow = h("div", { id: "bot-glow" });
    this.botCanvas = h("canvas", { id: "bot-canvas" });
    this.greetingCanvas = h("canvas", { id: "greeting-canvas" });
    this.miniGrid = h("div", { id: "mini-grid" });
    this.clockEl = h("div", { id: "island-clock" });
    this.countdown = h("div", { id: "countdown" });
    this.compactTimerDot = h("i", { class: "compact-timer-dot" });
    this.compactTimerLabel = h("span", { class: "compact-timer-label" });
    this.compactTimer = h(
      "button",
      {
        id: "compact-timer",
        onmousedown: (e) => e.stopPropagation(),
        onclick: (e) => {
          e.stopPropagation();
          const me = e as MouseEvent;
          if (me.button === 0) {
            actions.setFocus("integration_coucoudoro");
            this.fsm.mouseEntered();
          }
        },
      },
      this.compactTimerDot,
      this.compactTimerLabel,
    );
    this.compactPlanDot = h("i", { class: "compact-plan-dot" });
    this.compactPlanLabel = h("span", { class: "compact-plan-label" });
    this.compactPlan = h(
      "button",
      {
        id: "compact-plan",
        title: tl("Claude plan usage"),
        style: "display: none !important;",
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
    this.contentEl.style.display = "none";
    this.contentEl.style.visibility = "hidden";
    this.contentEl.style.opacity = "0";
    this.contentEl.style.pointerEvents = "none";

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

    this.activityHostEl = h("div", { id: "island-activity-host", class: "island-activity-host" });
    this.clipEl = h(
      "div",
      { id: "island-clip" },
      this.greetingCanvas,
      this.uploadCanvas.el,
      this.contentEl,
      this.activityHostEl,
    );
    this.islandEl = h(
      "div",
      { id: "island" },
      this.clipEl,
      this.botGlow,
      this.botCanvas,
      this.batteryEl,
      this.miniGrid,
      this.compactTimer,
      this.compactPlan,
      this.clockEl,
      this.closedEl,
      this.tuckEl,
      this.countdown,
    );

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
    this.greetingCanvas.height = Math.round(150 * dpr);
    this.greetingCanvas.style.width = `${EXPANDED_W}px`;
    this.greetingCanvas.style.height = "150px";

    this.root.append(this.wakeStrip, this.closedMeasureHost, this.islandEl);
    this.applyGeometry();
    this.syncBatteryVisibility();

    // Mount single IslandCN activity host inside Coucou Dynamic Island
    this.reactRoot = createRoot(this.activityHostEl);
    this.reactRoot.render(createElement(ActivityDispatcherHost));

    const syncActivityVisibility = (wasActive: boolean, isNowActive: boolean) => {
      this.activityHostEl.classList.toggle("active", isNowActive);
      this.islandEl.classList.toggle("transfer-active", this.transferActive);
      this.islandEl.classList.toggle("call-active", this.callActive);
      if (wasActive !== isNowActive) {
        if (isNowActive && this.collapsed) {
          this.expandNativeEnvelope();
        }
        if (isNowActive) {
          // Strictly suppress avatar, blur, and glow from the activity presentation
          this.botCanvas.style.display = "none";
          this.botCanvas.style.visibility = "hidden";
          this.botCanvas.style.opacity = "0";
          this.greetingCanvas.style.display = "none";
          this.greetingCanvas.style.visibility = "hidden";
          this.greetingCanvas.style.opacity = "0";
          this.botGlow.style.display = "none";
          this.botGlow.style.visibility = "hidden";
          this.botGlow.style.opacity = "0";
          this.syncBatteryVisibility();
        } else {
          // Activity has completed, cancelled, or ended and been dismissed!
          // Explicitly restore all Dynamic Island elements that were hidden!
          this.botCanvas.style.display = "";
          this.botCanvas.style.visibility = "";
          this.greetingCanvas.style.display = "";
          this.greetingCanvas.style.visibility = "";
          this.botGlow.style.display = "";
          this.botGlow.style.visibility = "";
          this.closedEl.style.display = "";
          this.batteryEl.style.display = "";
          this.batteryEl.style.opacity = "";
          this.batteryEl.style.visibility = "";
          this.clockEl.style.display = "";
          this.miniGrid.style.display = "";
          this.compactTimer.style.display = "";
          this.compactPlan.style.display = "";
          this.closedKey = ""; // force re-computation of closed island content

          // If the island was not intentionally expanded into an app card,
          // ensure the FSM returns cleanly to "hidden" (resting closed notch/island geometry)
          if (State.mode !== "expanded") {
            this.fsm.forceHidden();
          }

          this.updateClosed();
          this.syncBatteryVisibility();
          this.updateBotTargets();
          this.updateWindowCollapsed();
          this.scheduleClosedLife();

          if (State.mode === "expanded") {
            const greetingActive = State.view === "greeting";
            const live = !greetingActive;
            this.contentEl.style.display = live ? "flex" : "none";
            this.contentEl.style.visibility = live ? "visible" : "hidden";
            this.contentEl.style.opacity = live ? "1" : "0";
            this.contentEl.style.pointerEvents = live && !this.uploadActive ? "auto" : "none";
            this.header.el.style.display = live ? "flex" : "none";
            this.header.el.style.visibility = live ? "visible" : "hidden";
            this.header.el.style.opacity = live ? "1" : "0";
            this.header.el.style.pointerEvents = live ? "auto" : "none";
          }
        }
      }
      this.animateGeometry();
      this.ensureRunning();
      this.syncDom();
    };

    this.disposers.push(
      subscribeActiveTransfer((active) => {
        const wasActive = this.activityActive;
        this.transferActive = active !== null;
        this.dirty = true;
        syncActivityVisibility(wasActive, this.activityActive);
      }),
      subscribeActiveCall((call) => {
        const wasActive = this.activityActive;
        this.callActive = call !== null && call.state !== "ended";
        this.currentCall = call;
        this.dirty = true;
        syncActivityVisibility(wasActive, this.activityActive);
      }),
      CoucoudoroController.shared.subscribe(() => {
        this.dirty = true;
        this.ensureRunning();
        this.syncDom();
      }),
      GlobalNotifications.subscribe(() => {
        this.closedKey = "";
        this.syncClosedLayout();
        this.updateBotTargets();
        this.dirty = true;
        this.ensureRunning();
        this.syncDom();
        if (
          this.startupPhase === "operational" &&
          State.mode === "compact" &&
          this.isSmartTucked &&
          !this.wasInIsland &&
          !this.fsm.pinned &&
          !this.activityActive
        ) {
          this.scheduleUnhoverTuck(450);
        }
      }),
      GlobalWelcomeMessages.subscribe(() => {
        this.closedKey = "";
        this.syncClosedLayout();
        this.updateBotTargets();
        this.dirty = true;
        this.ensureRunning();
        this.syncDom();
        if (
          this.startupPhase === "operational" &&
          State.mode === "compact" &&
          this.isSmartTucked &&
          !this.wasInIsland &&
          !this.fsm.pinned &&
          !this.activityActive
        ) {
          this.scheduleUnhoverTuck(450);
        }
      }),
    );
    void BatteryMonitor.start();
    this.disposers.push(
      () => BatteryMonitor.stop(),
      BatteryMonitor.subscribe((state) => {
        this.onBatteryStateChange(state);
      }),
    );
    const trackEvent = <T>(ev: string, fn: (payload: T) => void) => {
      void onEvent<T>(ev, fn).then((unlisten) => {
        if (this.destroyed) {
          unlisten();
        } else {
          this.disposers.push(unlisten);
        }
      });
    };
    trackEvent<{ app: string; title?: string; body?: string; image?: string; id?: string }>("system-notification", (e) => {
      if (isCallNotification(e.app, e.title, e.body)) {
        setActiveCall({
          id: e.id || `${e.app}_call_${Date.now()}`,
          caller: e.title || "WhatsApp",
          subtitle: e.body || "Incoming WhatsApp call",
          avatar: e.image,
          state: "ringing",
          timestamp: Date.now(),
        });
        return;
      }
      GlobalNotifications.push({ app: e.app, title: e.title, body: e.body });
    });
    trackEvent<{ status: string; away_minutes: number; user_name?: string }>("user-presence", (e) => {
      if (e.status === "returned") {
        GlobalWelcomeMessages.setUserPresent(true);
        if (!needsCompanionOnboarding(State.settings)) {
          GlobalWelcomeMessages.onUserReturned(e.away_minutes, e.user_name);
        }
      } else if (e.status === "away") {
        GlobalWelcomeMessages.setUserPresent(false);
        if (!needsCompanionOnboarding(State.settings)) {
          GlobalWelcomeMessages.onUserAway(e.away_minutes);
        }
      }
    });
    trackEvent<{ isMaximized: boolean; isDesktop: boolean; app?: string }>("smart-notch-state", (e) => {
      this.onForegroundStateChange(e.isMaximized, e.isDesktop, e.app ?? null);
    });
    void Bridge.getForegroundWindowState().then((st) => {
      if (st) this.onForegroundStateChange(st.isMaximized, st.isDesktop, st.app);
    });
    window.addEventListener("keydown", (e) => {
      if (e.altKey && e.code === "KeyM") {
        this.onForegroundStateChange(!State.foregroundMaximized, State.foregroundMaximized, State.foregroundMaximized ? "desktop" : "chrome");
      }
    });

    // Avatar lifecycle & GPU context restoration
    this.avatarLifecycle.initialize();
    this.botCanvas.addEventListener("contextlost", (e) => {
      e.preventDefault();
      this.avatarLifecycle.onContextLost();
    });
    this.botCanvas.addEventListener("contextrestored", () => {
      this.avatarLifecycle.onContextRestored();
      this.recoverAvatar("contextrestored");
    });
    document.addEventListener("visibilitychange", () => {
      const visible = document.visibilityState === "visible";
      this.avatarLifecycle.onVisibilityChange(visible);
      if (visible) {
        this.canvasPx = 0;
        this.canvasH = 0;
        this.closedKey = "";
        this.syncClosedLayout();
        this.dirty = true;
        this.updateBotTargets();
        this.ensureRunning();
      }
    });
    window.addEventListener("focus", () => {
      this.avatarLifecycle.onVisibilityChange(true);
      this.updateBotTargets();
      this.ensureRunning();
    });
    window.addEventListener("pageshow", () => {
      this.avatarLifecycle.onVisibilityChange(true);
      this.canvasPx = 0;
      this.canvasH = 0;
      this.closedKey = "";
      this.syncClosedLayout();
      this.updateBotTargets();
      this.ensureRunning();
    });

    this.resizeHandler = () => this.onViewportResize();
    window.addEventListener("resize", this.resizeHandler);

    if (typeof ResizeObserver !== "undefined") {
      this.closedResizeObserver = new ResizeObserver(() => {
        if (this.destroyed) return;
        const hasText = (this.closedText.textContent ?? "").trim().length > 0;
        if (!hasText || !this.closedEl.classList.contains("on")) return;
        this.scheduleClosedRevalidation();
      });
      this.closedResizeObserver.observe(this.closedMeasureText);
    }

    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (fonts) {
      const onFontChange = () => {
        if (this.destroyed) return;
        this.closedKey = "";
        this.syncClosedLayout();
      };
      this.fontLoadHandler = onFontChange;
      fonts.addEventListener?.("loadingdone", onFontChange);
      void fonts.ready?.then(onFontChange);
    }

    this.syncClosedLayout();
    this.updateBotTargets();
  }

  /** Releases observers, font listeners, animation frames, and timers. */
  destroy() {
    this.destroyed = true;
    this.closedLayoutGen++;
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose();
      } catch {}
    }
    if (this.unhoverTuckTimer != null) {
      window.clearTimeout(this.unhoverTuckTimer);
      this.unhoverTuckTimer = null;
    }
    if (this.closedMeasureRaf != null) {
      cancelAnimationFrame(this.closedMeasureRaf);
      this.closedMeasureRaf = null;
    }
    this.closedResizeObserver?.disconnect();
    this.closedResizeObserver = null;
    if (this.fontLoadHandler && typeof document !== "undefined") {
      document.fonts?.removeEventListener?.("loadingdone", this.fontLoadHandler);
      this.fontLoadHandler = null;
    }
    if (this.clockTimer != null) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = null as unknown as number | undefined;
    }
    if (this.morphTimer != null) {
      window.clearTimeout(this.morphTimer);
      this.morphTimer = null;
    }
    if (this.hoverWakeTimer != null) {
      window.clearTimeout(this.hoverWakeTimer);
      this.hoverWakeTimer = null;
    }
    if (this.resizeHandler) {
      window.removeEventListener?.("resize", this.resizeHandler);
      this.resizeHandler = null;
    }
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (this.closedLife != null) {
      window.clearTimeout(this.closedLife);
      this.closedLife = null;
    }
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
          if (!this.wasInIsland) {
            this.fsm.mouseLeft();
            if (this.isSmartTucked && !this.fsm.pinned && !this.activityActive) {
              this.scheduleUnhoverTuck(450);
            }
          }
          break;
        case "home": {
          const nextView = this.openingView();
          if (nextView === "onboarding") {
            this.fsm.pinned = true;
            this.fsm.cancelTimers();
            State.isPinned = true;
          }
          this.expand(nextView);
          if (!this.wasInIsland && nextView !== "onboarding") this.fsm.mouseLeft();
          // Hooks may have been installed in a terminal since: the idle cards
          // say so on the next open, without polling while the island is shut.
          void refreshHookPills();
          break;
        }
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
    this.launchIntro();
  }

  launchIntro() {
    this.startupPhase = "greeting";
    this.expandNativeEnvelope();
    this.fsm.launch();
    this.syncClosedLayout();
    this.applyGeometry();
    this.updateBotTargets();
    requestAnimationFrame(() => {
      void Bridge.islandReady();
    });
  }

  // ── Mode / view ─────────────────────────────────────────────────────────────

  private setMode(mode: IslandMode) {
    const prev = State.mode;
    if (mode === prev) return;
    this.transitionTracker.bumpEpoch();
    State.mode = mode;
    if ((prev === "hidden") !== (mode === "hidden")) {
      // Closed vs non-closed uses different bitmap height (hCss); force resize validation.
      this.canvasH = 0;
    }
    if (mode !== "hidden" && this.wasInIsland && this.unhoverTuckTimer != null) {
      window.clearTimeout(this.unhoverTuckTimer);
      this.unhoverTuckTimer = null;
    }
    this.islandEl.classList.toggle("expanded", mode === "expanded");
    if (mode !== "expanded") {
      this.contentEl.style.display = "none";
      this.contentEl.style.visibility = "hidden";
      this.contentEl.style.opacity = "0";
      this.contentEl.style.pointerEvents = "none";
      this.header.el.style.display = "none";
      this.header.el.style.visibility = "hidden";
      this.header.el.style.opacity = "0";
      this.header.el.style.pointerEvents = "none";
    }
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
    // Expand native panel envelope before syncing closed layout & animating targets so
    // non-hidden modes never push collapsed size or clip inside the resting viewport.
    this.updateWindowCollapsed();
    this.closedKey = "";
    this.syncClosedLayout();
    this.updateBotTargets();
    this.dirty = true;
    this.syncBatteryVisibility();
    this.scheduleClosedLife();
    this.animateGeometry(modeOrder(mode) < modeOrder(prev));
    State.notify();
    this.ensureRunning();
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
    if (this.onboardingActive) return;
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
    if (this.onboardingActive && view !== "approval" && view !== "question") return;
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
    if (State.view === "onboarding" || needsCompanionOnboarding(State.settings)) {
      return "onboarding";
    }
    return this.updateHintOn() ? "update" : State.defaultView();
  }

  reveal() {
    if (State.mode === "hidden" && (GlobalWelcomeMessages.active() || GlobalNotifications.active())) {
      this.updateClosed();
      return;
    }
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
    // The greeting, onboarding, and drop sequence own Mochi here.
    if (State.mode === "expanded" && (State.view === "greeting" || State.view === "onboarding" || this.uploadActive)) return;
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
    // The greeting, onboarding, and drop sequence own Mochi here.
    const busy = State.mode === "expanded" && (State.view === "greeting" || State.view === "onboarding" || this.uploadActive);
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
    if (State.paused || this.onboardingActive) return;
    if (this.dragLeaveTimer != null && e.type !== "leave") {
      window.clearTimeout(this.dragLeaveTimer);
      this.dragLeaveTimer = null;
    }

    // When Vayli Drop is active, route file drag-and-drop directly to the coudrop view
    if (State.view === "coudrop") {
      const activeHost = this.views.get("coudrop");
      if (e.type === "enter" || e.type === "over") {
        activeHost?.onDragOver?.(true);
        return;
      }
      if (e.type === "leave") {
        activeHost?.onDragOver?.(false);
        return;
      }
      if (e.type === "drop") {
        activeHost?.onDragOver?.(false);
        if (e.paths && e.paths.length > 0) {
          activeHost?.onFileDrop?.(e.paths);
        }
        return;
      }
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

  /**
   * Smart / Minimal tucking:
   * - `minimal`: tucked chevron tab at all times when idle & unhovered
   * - `smart`: full resting island on desktop / restored apps;
   *            tucked chevron tab over maximized / fullscreen apps
   * - `always` / `hidden`: never smart-tucked
   */
  get isSmartTucked(): boolean {
    return resolveSmartTuckedState({
      visibility: State.settings.visibility,
      smartNotchEnabled: State.settings.smartNotch,
      foregroundMaximized: State.foregroundMaximized,
      mouseInside: this.wasInIsland,
      pinned: this.fsm.pinned,
      mode: State.mode,
      activityActive: this.activityActive,
      uploadActive: this.uploadActive,
      onboardingActive: this.onboardingActive,
      hasWelcome: GlobalWelcomeMessages.active() != null,
      hasNotification: GlobalNotifications.active() != null,
    });
  }

  private get visualTucked(): boolean {
    if (this.isSmartTucked) return true;
    if (this.collapsed || this.windowEnvelope !== "expanding" || !IS_TAURI) return false;
    const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    return !isPanelViewportExpanded(vw, vh);
  }

  /**
   * Resolves whether the numeric battery percentage label should be presented.
   * Respects user preference (Settings -> Appearance -> Resting Notch -> Battery percentage).
   * Suppressed in compact Smart / Minimal states to keep the resting silhouette uncluttered.
   */
  private effectiveShowBatteryPercentage(): boolean {
    if (this.visualTucked) {
      return false;
    }
    return resolveShowBatteryPercentage(State.settings);
  }

  /** The closed island stays on screen (anything but "hidden"), or when a welcome/notification is active. */
  private get closedShows(): boolean {
    if (GlobalWelcomeMessages.active() != null || GlobalNotifications.active() != null) {
      return true;
    }
    const vis = State.settings.visibility ?? (closedIsland(State.settings.closedIsland) === "hidden" ? "hidden" : "always");
    if (vis === "hidden") return false;
    if (resolveShowBattery(State.settings)) return true;
    return closedIsland(State.settings.closedIsland) !== "hidden";
  }

  private get isIslandStyle(): boolean {
    return resolveNotchStyle(State.settings) === "island";
  }

  private hasActiveClosedBanner(): boolean {
    return !this.onboardingActive && (GlobalNotifications.active() != null || GlobalWelcomeMessages.active() != null);
  }

  private closedCornerRadius(isIsland: boolean, hh: number): number {
    if (!isIsland) {
      return this.closedMultiline ? Math.min(Math.round(hh / 2), 14) : 10;
    }
    return this.closedMultiline ? Math.min(Math.round(hh / 2), CLOSED_MULTILINE_CORNER) : Math.max(6, Math.round(hh / 2));
  }

  private targetSize(): { w: number; h: number; r: number } {
    const scale = resolveNotchScale(State.settings);
    const isIsland = this.isIslandStyle;
    // Hold growth at the ultra-compact indicator until native WebView2 viewport has expanded
    // to PANEL_W x PANEL_H, preventing clipped flat-black-rectangle intermediates.
    if (
      !this.collapsed &&
      this.windowEnvelope === "expanding" &&
      !isViewportReadyForTarget({
        viewportW: window.innerWidth > 0 ? window.innerWidth : PANEL_W,
        viewportH: window.innerHeight > 0 ? window.innerHeight : PANEL_H,
        targetW: 0,
        targetH: 0,
        targetTopOffset: 0,
        isTauri: IS_TAURI,
      })
    ) {
      return { w: MINIMAL_TUCK_W, h: MINIMAL_TUCK_H, r: MINIMAL_TUCK_R };
    }
    if (this.isSmartTucked) {
      return { w: MINIMAL_TUCK_W, h: MINIMAL_TUCK_H, r: MINIMAL_TUCK_R };
    }
    if (this.callActive) {
      const isRinging = this.currentCall?.state === "ringing" || this.currentCall?.state === "accepting";
      if (isRinging) {
        return { w: Math.round(374 * scale), h: Math.round(84 * scale), r: Math.round(42 * scale) };
      } else {
        return { w: Math.round(242 * scale), h: Math.round(37 * scale), r: Math.round(18.5 * scale) };
      }
    }
    if (this.transferActive) {
      return { w: Math.round(448 * scale), h: Math.round(68 * scale), r: Math.round(34 * scale) };
    }
    const hasActiveNotchBanner = this.hasActiveClosedBanner();
    if ((State.mode === "hidden" || (State.mode === "compact" && hasActiveNotchBanner)) && this.closedShows) {
      return {
        w: this.closedW,
        h: this.closedH,
        r: this.closedCornerRadius(isIsland, this.closedH),
      };
    }
    let { w, h } = islandSize(State.mode, State.view, State.chatHistory.length, State.chatPicking);
    if (State.mode === "compact") {
      const compactH = isIsland ? CLOSED_ISLAND_H : NOTCH_H;
      w = Math.round(w * scale);
      h = Math.round(compactH * scale);
    }
    if (State.mode === "expanded" && State.view === "question" && State.pendingApproval?.questions) {
      h = QUESTION_PICKER_H;
    }
    if (State.mode === "expanded" && State.view === "overview" && State.focusTask?.id === WHATSAPP_ID) {
      h = VIEW_LAYOUTS.coudrop.height;
    }
    const r = State.mode === "expanded" ? (isIsland ? 28 : EXPANDED_CORNER) : (isIsland ? Math.max(6, Math.round(h / 2)) : ROUNDED_CORNER);
    const guarded = guardVisibleIslandGeometry({
      mode: State.mode,
      hasClosedShell: this.closedShows,
      isSmartTucked: this.isSmartTucked,
      activityActive: this.activityActive,
      w,
      h,
    });
    return { w: guarded.w, h: guarded.h, r };
  }

  private animateGeometry(shrinking?: boolean) {
    const scale = resolveNotchScale(State.settings);
    const { w, h, r } = this.targetSize();
    const isShrinking =
      shrinking ??
      (w <= this.width.value && h <= this.height.value && (w < this.width.value || h < this.height.value));
    const isIsland = this.isIslandStyle;
    const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const waitingForEnvelope =
      !this.collapsed &&
      this.windowEnvelope === "expanding" &&
      !isViewportReadyForTarget({
        viewportW: vw,
        viewportH: vh,
        targetW: w,
        targetH: h,
        targetTopOffset: isIsland ? 10 : 0,
        isTauri: IS_TAURI,
      });
    const isTucked = this.isSmartTucked || waitingForEnvelope;
    const targetTop = isTucked ? 0 : (isIsland ? 10 : 0);
    const isCallRinging = this.callActive && (this.currentCall?.state === "ringing" || this.currentCall?.state === "accepting");
    const callTargetRadius = isCallRinging ? Math.round(42 * scale) : Math.round(18.5 * scale);
    const showingClosedShell =
      (State.mode === "hidden" || (State.mode === "compact" && this.hasActiveClosedBanner())) && this.closedShows;
    const closedTopR = showingClosedShell ? this.closedCornerRadius(isIsland, h) : Math.max(6, Math.round(h / 2));
    const targetTopR = isTucked
      ? 0
      : isIsland
        ? this.activityActive
          ? (this.callActive ? callTargetRadius : Math.round(34 * scale))
          : State.mode === "expanded"
            ? 28
            : closedTopR
        : 0;

    if (
      shrinking === undefined &&
      w === this.width.target &&
      h === this.height.target &&
      r === this.radius.target &&
      targetTop === this.topOffset.target &&
      targetTopR === this.topRadius.target
    ) {
      this.ensureRunning();
      return;
    }

    if (isShrinking) {
      this.width.curveTowards(w);
      this.height.curveTowards(h);
      this.radius.curveTowards(r);
      this.topOffset.curveTowards(targetTop);
      this.topRadius.curveTowards(targetTopR);
    } else {
      this.width.springTo(w);
      this.height.springTo(h);
      this.radius.springTo(r);
      this.topOffset.springTo(targetTop);
      this.topRadius.springTo(targetTopR);
    }
    this.ensureRunning();
  }

  private reportGeometryDiagnostics(codes: string[]) {
    if (codes.length === 0) return;
    const key = `${codes.join(",")}|${State.mode}|${this.collapsed}|${this.windowEnvelope}`;
    if (key === this.lastDiagnosticKey) return;
    this.lastDiagnosticKey = key;
    void Bridge.log(`[island-geometry] ${codes.join(",")} mode=${State.mode} collapsed=${this.collapsed} env=${this.windowEnvelope} vw=${window.innerWidth} vh=${window.innerHeight}`);
  }

  private applyGeometry() {
    const scale = resolveNotchScale(State.settings);
    const viewportW = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const viewportH = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const envelopeClamped =
      !this.collapsed &&
      this.windowEnvelope === "expanding" &&
      (IS_TAURI ? !isPanelViewportExpanded(viewportW, viewportH) : false);
    const isTucked = this.isSmartTucked || envelopeClamped;
    const isIsland = this.isIslandStyle;

    const guarded = guardVisibleIslandGeometry({
      mode: State.mode,
      hasClosedShell: this.closedShows,
      isSmartTucked: isTucked,
      activityActive: this.activityActive,
      w: envelopeClamped ? Math.min(this.width.value, MINIMAL_TUCK_W) : this.width.value,
      h: envelopeClamped ? Math.min(this.height.value, MINIMAL_TUCK_H) : this.height.value,
    });
    let w = guarded.w;
    let hh = guarded.h;
    if (this.closedShows && State.mode !== "hidden" && !this.activityActive && !isTucked && !envelopeClamped) {
      hh = Math.max(hh, 24);
    }
    const r = this.radius.value;
    const maxSafeTop = this.collapsed ? Math.max(0, viewportH - hh) : Math.max(0, viewportH - 12);
    const rawTopOffset = envelopeClamped ? 0 : clamp(this.topOffset.value, 0, maxSafeTop);

    const isCallRinging = this.callActive && (this.currentCall?.state === "ringing" || this.currentCall?.state === "accepting");
    const callTargetRadius = isCallRinging ? Math.round(42 * scale) : Math.round(18.5 * scale);
    const radii = computeBorderRadii({
      isIsland,
      isTucked,
      mode: State.mode,
      hh,
      topOffset: rawTopOffset,
      topRadiusVal: this.topRadius.value,
      radiusVal: r,
      activityActive: this.activityActive,
      activityRadius: callTargetRadius,
    });

    const validated = validatePresentationGeometry({
      mode: State.mode,
      isIsland,
      isTucked,
      hasClosedShell: this.closedShows,
      activityActive: this.activityActive,
      idleHidden: guarded.idleHidden,
      w,
      h: hh,
      topOffset: rawTopOffset,
      topR: radii.topR,
      botR: radii.botR,
      viewportW,
      viewportH,
      windowEnvelope: this.windowEnvelope,
    });
    this.reportGeometryDiagnostics(validated.diagnostics);

    w = validated.geometry.w;
    hh = validated.geometry.h;
    const topOffset = validated.geometry.topOffset;
    const topR = validated.geometry.topR;
    const botR = validated.geometry.botR;
    // Open under GNOME's top panel: the island still hangs from the top edge,
    // its content starts below the panel (which takes the clicks over it).
    const inset = this.contentTop();

    this.islandEl.classList.toggle("expanded", State.mode === "expanded");
    this.islandEl.classList.toggle("tucked", isTucked);
    this.islandEl.classList.toggle("hover-primed", envelopeClamped && this.wasInIsland);
    this.islandEl.classList.toggle("idle-hidden", validated.geometry.idleHidden);
    this.islandEl.classList.toggle("style-island", isIsland);
    this.islandEl.classList.toggle("style-notch", !isIsland);
    this.islandEl.classList.toggle("transfer-active", this.transferActive);
    this.islandEl.classList.toggle("call-active", this.callActive);
    this.islandEl.style.top = `${topOffset}px`;
    this.islandEl.style.width = `${w}px`;
    this.islandEl.style.height = `${hh + inset}px`;
    this.islandEl.style.borderTop = inset > 0 ? `${inset}px solid #000` : "";
    this.islandEl.style.borderRadius = `${topR}px ${topR}px ${botR}px ${botR}px`;

    this.islandEl.style.transform = `translateX(-50%)`;
    // These follow the island as it resizes, so they belong here rather than in
    // the state-driven DOM sync.
    this.miniGrid.style.left = `${w - 40 - 14.5}px`;
    this.miniGrid.style.top = `${hh / 2 - 14.5}px`;
    this.clockEl.style.height = `${hh}px`;
    this.greetingCanvas.style.left = `${(w - EXPANDED_W) / 2}px`;
    this.uploadCanvas.el.style.left = `${(w - EXPANDED_W) / 2}px`;

    const rect = computePanelSpaceRect({
      collapsed: this.collapsed,
      idleHidden: validated.geometry.idleHidden,
      isTauri: IS_TAURI,
      viewportW,
      w,
      topOffset,
      h: hh + inset,
    });
    const p = this.pushedRect;
    if (Math.abs(p.x - rect.x) > 0.5 || Math.abs(p.w - rect.w) > 0.5 || Math.abs(p.h - rect.h) > 0.5 || Math.abs(p.y - rect.y) > 0.5) {
      this.pushedRect = rect;
      void Bridge.setIslandRect(rect.x, rect.y, rect.w, rect.h);
    }
  }

  /** Island rect in window coordinates (origin top-left of the 720×320 window). */
  private islandRect(): { x: number; y: number; w: number; h: number } {
    const w = this.width.value;
    const hh = this.height.value;
    const topOffset = this.topOffset.value;
    const viewportW = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    return { x: (viewportW - w) / 2, y: topOffset + this.contentTop(), w, h: hh };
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

  /** Cancels any pending collapse/morph timers and ensures native window can expand to full panel. */
  private expandNativeEnvelope() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (this.morphTimer != null) {
      window.clearTimeout(this.morphTimer);
      this.morphTimer = null;
    }
    const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const alreadyPanel = !IS_TAURI || isPanelViewportExpanded(vw, vh);
    const wasCollapsed = this.collapsed;
    this.collapsed = false;
    this.collapsedTo = { w: 0, h: 0 };
    if (!alreadyPanel) {
      this.windowEnvelope = "expanding";
      if (this.hoverWakeTimer == null) {
        const epoch = this.transitionTracker.epoch;
        let retries = 0;
        const checkEnvelope = () => {
          this.hoverWakeTimer = null;
          if (this.destroyed || !this.transitionTracker.isCurrent(epoch) || this.windowEnvelope !== "expanding") return;
          const cw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
          const ch = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
          if (isPanelViewportExpanded(cw, ch)) {
            this.onViewportResize();
          } else if (retries < 2) {
            retries += 1;
            void Bridge.setCollapsed(false);
            this.hoverWakeTimer = window.setTimeout(checkEnvelope, 140);
          }
        };
        this.hoverWakeTimer = window.setTimeout(checkEnvelope, 140);
      }
    } else {
      this.windowEnvelope = "expanded";
    }
    if (wasCollapsed || !alreadyPanel) {
      void Bridge.setCollapsed(false);
    }
  }

  private onViewportResize() {
    if (this.destroyed) return;
    if (this.windowEnvelope === "expanding") {
      const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
      const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
      if (!IS_TAURI || isPanelViewportExpanded(vw, vh)) {
        this.windowEnvelope = "expanded";
        if (this.hoverWakeTimer != null) {
          window.clearTimeout(this.hoverWakeTimer);
          this.hoverWakeTimer = null;
        }
        this.closedKey = "";
        this.syncClosedLayout();
        this.updateBotTargets();
        this.animateGeometry(false);
        this.dirty = true;
        this.ensureRunning();
      }
    } else if (!this.collapsed && State.mode === "hidden" && this.closedEl.classList.contains("on")) {
      this.scheduleClosedRevalidation();
    }
  }

  private scheduleUnhoverTuck(delayMs = 480) {
    if (this.unhoverTuckTimer != null) window.clearTimeout(this.unhoverTuckTimer);
    const epoch = this.transitionTracker.epoch;
    this.unhoverTuckTimer = window.setTimeout(() => {
      this.unhoverTuckTimer = null;
      if (this.destroyed || this.wasInIsland || this.fsm.pinned || this.activityActive) return;
      if (!this.transitionTracker.isCurrent(epoch)) {
        this.reportGeometryDiagnostics(["NOTCH_STALE_TRANSITION"]);
        return;
      }
      if (this.isSmartTucked) {
        if (State.mode === "compact") {
          this.fsm.forceHidden();
        } else {
          this.animateGeometry(true);
          if (this.collapsed && State.mode === "hidden") this.sendCollapsedSize();
        }
      }
    }, delayMs);
  }

  // ── Window collapse (hidden → tiny wake strip, zero polling) ────────────────

  private updateWindowCollapsed() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (this.hoverWakeTimer != null) {
      window.clearTimeout(this.hoverWakeTimer);
      this.hoverWakeTimer = null;
    }
    if (this.activityActive) {
      if (this.collapsed) {
        this.expandNativeEnvelope();
      }
      return;
    }
    if (this.startupPhase !== "operational") {
      return;
    }
    if (State.mode === "hidden") {
      // Let the island finish folding, then shrink the window to it — to the
      // closed island, or to the wake strip when that shows nothing: from
      // there nothing polls the cursor at all.
      const epoch = this.transitionTracker.epoch;
      this.collapseTimer = window.setTimeout(() => {
        this.collapseTimer = null;
        if (this.destroyed || !this.transitionTracker.isCurrent(epoch) || State.mode !== "hidden" || this.wasInIsland) {
          if (!this.transitionTracker.isCurrent(epoch)) this.reportGeometryDiagnostics(["NOTCH_STALE_TRANSITION"]);
          return;
        }
        this.collapsed = true;
        this.windowEnvelope = "collapsed";
        this.sendCollapsedSize(true);
      }, 420);
    } else {
      const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
      const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
      if (this.collapsed || this.windowEnvelope === "collapsed" || (IS_TAURI && !isPanelViewportExpanded(vw, vh))) {
        // Grow the window back before the island animates open.
        this.expandNativeEnvelope();
      }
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

  /** Unified hover entry from collapsed indicator, wake strip, or DOM pointerenter. */
  private enterHoverFromPointer() {
    if (this.destroyed || State.paused || this.activityActive) return;
    if (this.unhoverTuckTimer != null) {
      window.clearTimeout(this.unhoverTuckTimer);
      this.unhoverTuckTimer = null;
    }
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (this.morphTimer != null) {
      window.clearTimeout(this.morphTimer);
      this.morphTimer = null;
    }
    if (State.mode === "hidden" && this.transitionTracker.recordHoverTransition(performance.now())) {
      this.reportGeometryDiagnostics(["NOTCH_HOVER_FEEDBACK_LOOP"]);
    }
    // Set wasInIsland BEFORE driving the FSM so wireFsm/isSmartTucked observe pointer presence
    // synchronously without bouncing through mouseLeft() on entry.
    this.wasInIsland = true;
    this.lastHoverEnterAt = performance.now();
    this.fsm.mouseEntered();
    const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    if (this.collapsed || (IS_TAURI && !isPanelViewportExpanded(vw, vh))) {
      this.expandNativeEnvelope();
    }
    this.animateGeometry(false);
    this.ensureRunning();
  }

  /** The pointer is on the folded window (Rust's `closed-hover`): the island wakes. */
  wakeFromClosed(_payload?: { x?: number; y?: number } | null) {
    const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    if (State.mode !== "hidden" && !this.collapsed && !(IS_TAURI && !isPanelViewportExpanded(vw, vh))) return;
    Sound.resume();
    this.enterHoverFromPointer();
  }

  /** Tells Rust the folded window's size: the closed island's, tucked size, or none (the strip). */
  private sendCollapsedSize(force = false) {
    if (this.startupPhase !== "operational" && !force) {
      return;
    }
    if (!this.collapsed || State.mode !== "hidden" || this.activityActive) {
      return;
    }
    if (this.morphTimer != null) {
      window.clearTimeout(this.morphTimer);
      this.morphTimer = null;
    }

    const isIsland = this.isIslandStyle;
    const isTucked = this.isSmartTucked;

    let size = { w: 0, h: 0 };

    if (isTucked) {
      size = computeSafeCollapsedWindowSize({
        contentW: MINIMAL_TUCK_W,
        contentH: MINIMAL_TUCK_H,
        shadowPadX: 0,
        topOffset: 0,
        shadowPadBottom: 0,
      });
    } else if (this.closedShows) {
      const shadowPadX = isIsland ? 24 : 0;
      const shadowPadBottom = isIsland ? 20 : 0;
      const topOffset = isIsland ? 10 : 0;
      size = computeSafeCollapsedWindowSize({
        contentW: this.closedW,
        contentH: this.closedH,
        shadowPadX,
        topOffset,
        shadowPadBottom,
      });
    }

    if (!force && size.w === this.collapsedTo.w && size.h === this.collapsedTo.h) return;

    // Morph Envelope:
    // If the window needs to expand (grow in width or height), expand native window immediately
    // so the expanding animations and box-shadows are never clipped by the window edges.
    // If the window needs to shrink, keep native window at its larger dimensions while the CSS/Canvas
    // animation retracts, and only clamp down to the smaller size after the animation settles.
    const needsImmediateGrow = size.w > this.collapsedTo.w || size.h > this.collapsedTo.h;

    if (needsImmediateGrow || force || this.collapsedTo.w === 0 || !this.collapsed) {
      this.collapsedTo = size;
      if (size.w > 0) void Bridge.setCollapsed(true, size.w, size.h);
      else void Bridge.setCollapsed(true);
    } else {
      const epoch = this.transitionTracker.epoch;
      this.morphTimer = window.setTimeout(() => {
        this.morphTimer = null;
        if (this.destroyed || !this.transitionTracker.isCurrent(epoch) || !this.collapsed || State.mode !== "hidden") {
          if (!this.transitionTracker.isCurrent(epoch)) this.reportGeometryDiagnostics(["NOTCH_STALE_TRANSITION"]);
          return;
        }
        this.collapsedTo = size;
        if (size.w > 0) void Bridge.setCollapsed(true, size.w, size.h);
        else void Bridge.setCollapsed(true);
      }, 360);
    }
  }

  /** Measures fallback single-line text width (used only when DOM probe lacks layout metrics). */
  private measureTextWidth(text: string, isIsland = this.isIslandStyle): number {
    if (!text) return 0;
    try {
      if (!this.measureCtx) {
        const c = document.createElement("canvas");
        this.measureCtx = c.getContext("2d");
      }
      if (this.measureCtx) {
        const fontPx = isIsland ? 12.5 : 12;
        this.measureCtx.font = `600 ${fontPx}px 'Bricolage Grotesque', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;
        const m = this.measureCtx.measureText(text);
        const letterSpacing = isIsland ? Math.ceil(text.length * fontPx * 0.015) : Math.ceil(text.length * fontPx * 0.01);
        return Math.ceil(m.width) + letterSpacing + 8;
      }
    } catch {}
    return text.length * 9;
  }

  private lastClosedBounds: ClosedBounds | null = null;
  private lastClosedFallbackSingleW = 0;
  private lastClosedText = "";
  private lastClosedAllowBanner = false;
  private lastClosedScale = 1;

  /**
   * Authoritative closed/banner content & dimension controller.
   * Commits content to the DOM, measures actual rendered CSS dimensions in an isolated
   * mirror probe, and updates pill geometry and collapsed native bounds synchronously,
   * followed by a generation-guarded post-commit rAF re-verification.
   */
  private updateClosed() {
    this.syncClosedLayout();
  }

  private syncClosedLayout() {
    if (this.activityActive) {
      this.closedLayoutGen++;
      this.lastWelcomeSig = "";
      this.closedMultiline = false;
      this.closedEl.classList.remove("on", "multiline");
      return;
    }

    const style = closedIsland(State.settings.closedIsland);
    const track = Spotify.state.track;
    const activeWelcome = GlobalWelcomeMessages.active();
    const activeNotif = GlobalNotifications.active();
    const hasActiveNotchBanner = !this.onboardingActive && (activeNotif != null || activeWelcome != null);
    const isClosedNotch = !this.onboardingActive && (State.mode === "hidden" || this.collapsed || (State.mode === "compact" && hasActiveNotchBanner));
    const content: ClosedContent | null = isClosedNotch
      ? closedContent(style, {
        now: new Date(),
        locale: language(),
        planUsage: State.planUsage,
        music: State.spotifyPlaying && track ? { title: track.title, artist: track.artist } : null,
        notification: activeNotif ? { text: activeNotif.text, dot: activeNotif.color, icon: activeNotif.icon } : null,
        welcome: activeWelcome ? { text: activeWelcome.text, bot: activeWelcome.bot } : null,
      })
      : null;

    const textToShow = content?.text ?? "";
    const hasVisibleClosedText = textToShow.trim().length > 0;
    const showBattery = resolveShowBattery(State.settings);
    const showPct = this.effectiveShowBatteryPercentage();
    const hasBattery = BatteryMonitor.getState().hasBattery;

    // In resting hidden mode: battery is only present in mochi style when text is not occupying the pill
    const batteryVisibleInClosed = !hasActiveNotchBanner && showBattery && hasBattery && style === "mochi" && !hasVisibleClosedText && !this.isSmartTucked;

    const isIsland = this.isIslandStyle;
    const scale = resolveNotchScale(State.settings);

    // closedText faithfully displays what closedContent provides for the selected condition.
    this.closedText.textContent = textToShow;
    this.closedEl.classList.toggle("note", content?.note === true);
    const isWelcomeBot = content?.isWelcome === true && content?.bot !== false;
    this.closedBotSlot.style.display = isWelcomeBot ? "inline-flex" : "none";
    if (content?.icon) {
      this.closedIcon.innerHTML = content.icon;
      this.closedIcon.style.display = "inline-flex";
      this.closedDot.style.display = "none";
    } else if (content?.dot) {
      this.closedIcon.style.display = "none";
      this.closedDot.style.display = "inline-block";
      this.closedDot.style.background = content.dot;
      this.closedDot.style.color = content.dot;
    } else {
      this.closedIcon.style.display = "none";
      this.closedDot.style.display = "none";
    }

    const shown = (State.mode === "hidden" || (State.mode === "compact" && hasActiveNotchBanner)) && this.closedShows;
    this.closedEl.classList.toggle("on", shown);
    this.closedEl.classList.toggle("notification", content?.isNotification === true);
    this.closedEl.classList.toggle("with-bot", content?.bot === true);
    this.closedEl.classList.toggle("welcome", content?.isWelcome === true);

    const welcomeSig = content?.isWelcome && shown ? textToShow : "";
    if (welcomeSig && welcomeSig !== this.lastWelcomeSig) {
      this.engine.triggerEmote("happy");
    }
    this.lastWelcomeSig = welcomeSig;

    this.islandEl.classList.toggle(
      "has-bot",
      !hasActiveNotchBanner && (content?.bot === true || (style === "mochi" && textToShow.length === 0))
    );

    this.syncBatteryVisibility();

    const screenW = State.screenWidth > 0 ? State.screenWidth : 1920;
    const key = `${style}|${textToShow}|${content?.dot ?? ""}|${content?.icon ?? ""}|${content?.note ?? false}|${content?.isNotification ?? false}|${content?.isWelcome ?? false}|${content?.bot ?? false}|${isIsland}|${batteryVisibleInClosed}|${showPct}|${this.isSmartTucked}|${scale}|${screenW}|${shown}`;
    if (key === this.closedKey) return;
    this.closedKey = key;

    const gen = ++this.closedLayoutGen;
    if (this.closedMeasureRaf != null) {
      cancelAnimationFrame(this.closedMeasureRaf);
      this.closedMeasureRaf = null;
    }

    const shadowPadX = !this.isSmartTucked && isIsland ? 24 : 0;
    const shadowPadBottom = !this.isSmartTucked && isIsland ? 20 : 0;
    const topOffset = !this.isSmartTucked && isIsland ? 10 : 0;
    const allowBannerExpansion = Boolean(content?.isWelcome || content?.isNotification);
    const bounds = computeClosedBounds({
      isIsland,
      scale,
      panelW: PANEL_W,
      panelH: PANEL_H,
      screenW,
      shadowPadX,
      topOffset,
      shadowPadBottom,
      hasText: textToShow.length > 0,
      allowBannerExpansion,
    });

    this.lastClosedBounds = bounds;
    this.lastClosedText = textToShow;
    this.lastClosedAllowBanner = allowBannerExpansion;
    this.lastClosedScale = scale;

    if (textToShow.length === 0) {
      this.lastClosedFallbackSingleW = 0;
      const restingW = style === "mochi"
        ? (batteryVisibleInClosed
            ? (isIsland ? (showPct ? 220 : 176) : (showPct ? 208 : 166))
            : (isIsland ? 88 : 80))
        : (isIsland ? 88 : 80);
      const size = computeClosedBoxSize({
        hasText: false,
        restingW,
        measuredSingleW: 0,
        scale,
        bounds,
      });
      this.applyClosedDimensions(size.w, size.h, size.multiline, hasActiveNotchBanner);
      return;
    }

    // Mirror current banner classes and DOM into the offscreen probe.
    this.syncClosedProbe(content, textToShow, isWelcomeBot, isIsland, batteryVisibleInClosed);

    const textW = this.measureTextWidth(textToShow, isIsland);
    let fallbackSingleW: number;
    if (content?.isNotification) {
      const hasIcon = Boolean(content.icon || content.dot);
      const iconW = hasIcon ? (content.icon ? 14 + 8 : 7 + 8) : 0;
      const pad = isIsland ? 20 : 16;
      fallbackSingleW = Math.ceil(textW + iconW + pad * 2 + 2);
    } else if (content?.isWelcome) {
      const botW = isWelcomeBot ? 20 + 8 : 0;
      const pad = isIsland ? 20 : 16;
      fallbackSingleW = Math.ceil(textW + botW + pad * 2 + 2);
    } else {
      const leftPad = content?.bot ? (isIsland ? 44 : 36) : (content?.dot ? 20 : (isIsland ? 22 : 16));
      const rightPad = batteryVisibleInClosed ? (isIsland ? 86 : 78) : (isIsland ? 22 : 16);
      fallbackSingleW = Math.ceil(textW + leftPad + rightPad + 12);
    }
    this.lastClosedFallbackSingleW = fallbackSingleW;

    const measured = this.measureProbeDimensions(bounds, textToShow, allowBannerExpansion, scale, fallbackSingleW);
    this.applyClosedDimensions(measured.w, measured.h, measured.multiline, hasActiveNotchBanner);

    if (shown && typeof requestAnimationFrame !== "undefined") {
      this.closedMeasureRaf = requestAnimationFrame(() => {
        this.closedMeasureRaf = null;
        this.revalidateClosedDimensions(gen);
      });
    }
  }

  private syncClosedProbe(
    content: ClosedContent | null,
    textToShow: string,
    isWelcomeBot: boolean,
    isIsland: boolean,
    batteryVisibleInClosed: boolean,
  ) {
    this.closedMeasureHost.className = "closed-measure-host";
    this.closedMeasureHost.classList.add(isIsland ? "style-island" : "style-notch");
    this.closedMeasureHost.classList.toggle("has-battery", batteryVisibleInClosed);
    this.closedMeasureHost.classList.toggle(
      "has-bot",
      this.islandEl.classList.contains("has-bot"),
    );

    this.closedMeasureEl.className = "closed-measure-box";
    this.closedMeasureEl.classList.toggle("note", content?.note === true);
    this.closedMeasureEl.classList.toggle("notification", content?.isNotification === true);
    this.closedMeasureEl.classList.toggle("with-bot", content?.bot === true);
    this.closedMeasureEl.classList.toggle("welcome", content?.isWelcome === true);

    this.closedMeasureBotSlot.style.display = isWelcomeBot ? "inline-flex" : "none";
    if (content?.icon) {
      this.closedMeasureIcon.innerHTML = content.icon;
      this.closedMeasureIcon.style.display = "inline-flex";
      this.closedMeasureDot.style.display = "none";
    } else if (content?.dot) {
      this.closedMeasureIcon.style.display = "none";
      this.closedMeasureDot.style.display = "inline-block";
    } else {
      this.closedMeasureIcon.style.display = "none";
      this.closedMeasureDot.style.display = "none";
    }
    this.closedMeasureText.textContent = textToShow;
  }

  private measureProbeDimensions(
    bounds: ClosedBounds,
    textToShow: string,
    allowBannerExpansion: boolean,
    scale: number,
    fallbackSingleW: number,
  ) {
    this.closedMeasureEl.classList.remove("multiline");
    this.closedMeasureEl.style.width = "max-content";
    this.closedMeasureEl.style.maxWidth = "none";
    this.closedMeasureEl.style.height = "auto";

    const singleRect = this.closedMeasureEl.getBoundingClientRect();
    const domSingleW = singleRect.width > 0 ? Math.ceil(singleRect.width) + 2 : 0;
    const measuredSingleW = Math.max(domSingleW, fallbackSingleW);
    const measuredSingleH = singleRect.height > 0 ? Math.ceil(singleRect.height) : undefined;
    const forceMultiline = allowBannerExpansion && textToShow.includes("\n");
    const scaleSingleLine = !allowBannerExpansion;
    const preferredSingleW = scaleSingleLine
      ? Math.max(measuredSingleW, Math.round(measuredSingleW * scale))
      : measuredSingleW;

    let measuredWrappedH: number | undefined;
    if (forceMultiline || preferredSingleW > bounds.maxW) {
      this.closedMeasureEl.classList.add("multiline");
      this.closedMeasureEl.style.width = `${bounds.maxW}px`;
      this.closedMeasureEl.style.maxWidth = `${bounds.maxW}px`;
      this.closedMeasureEl.style.height = "auto";
      const wrappedRect = this.closedMeasureEl.getBoundingClientRect();
      if (wrappedRect.height > 0) {
        measuredWrappedH = Math.ceil(wrappedRect.height) + 2;
      } else {
        const innerTextSpan = Math.max(120, bounds.maxW - 68);
        const estimatedLines = Math.max(2, Math.ceil(measuredSingleW / innerTextSpan));
        measuredWrappedH = estimatedLines * 18 + 22;
      }
    }

    return computeClosedBoxSize({
      hasText: true,
      restingW: 0,
      measuredSingleW,
      measuredSingleH,
      measuredWrappedH,
      forceMultiline,
      scale,
      scaleSingleLine,
      bounds,
    });
  }

  private scheduleClosedRevalidation() {
    if (this.destroyed || this.closedMeasureRaf != null) return;
    if (!(State.mode === "hidden" || (State.mode === "compact" && this.hasActiveClosedBanner()))) return;
    const gen = this.closedLayoutGen;
    this.closedMeasureRaf = requestAnimationFrame(() => {
      this.closedMeasureRaf = null;
      this.revalidateClosedDimensions(gen);
    });
  }

  private revalidateClosedDimensions(gen: number) {
    if (this.destroyed || gen !== this.closedLayoutGen) return;
    if (this.activityActive || !this.lastClosedBounds || this.lastClosedText.length === 0) return;
    const hasBanner = this.hasActiveClosedBanner();
    const showingClosedShell = (State.mode === "hidden" || (State.mode === "compact" && hasBanner)) && this.closedShows;
    if (!showingClosedShell) return;

    const measured = this.measureProbeDimensions(
      this.lastClosedBounds,
      this.lastClosedText,
      this.lastClosedAllowBanner,
      this.lastClosedScale,
      this.lastClosedFallbackSingleW,
    );
    this.applyClosedDimensions(measured.w, measured.h, measured.multiline, hasBanner);
  }

  private applyClosedDimensions(w: number, h: number, multiline: boolean, _hasActiveNotchBanner: boolean) {
    this.closedEl.classList.toggle("multiline", multiline);
    const dimsChanged = w !== this.closedW || h !== this.closedH || multiline !== this.closedMultiline;
    this.closedW = w;
    this.closedH = h;
    this.closedMultiline = multiline;

    if (State.mode !== "expanded") {
      const target = this.targetSize();
      const targetsDiffer =
        target.w !== this.width.target ||
        target.h !== this.height.target ||
        target.r !== this.radius.target;
      if (dimsChanged || targetsDiffer) {
        const shrinking =
          target.w <= this.width.value &&
          target.h <= this.height.value &&
          (target.w < this.width.value || target.h < this.height.value);
        this.animateGeometry(shrinking);
        this.updateBotTargets();
        if (this.collapsed && State.mode === "hidden" && !this.activityActive) {
          this.sendCollapsedSize();
        }
      }
    }
  }

  private onBatteryStateChange(state: BatteryState) {
    const showPct = this.effectiveShowBatteryPercentage();
    updateBatteryElement(this.batteryEl, state, showPct);
    this.syncBatteryVisibility();
    if (State.mode === "hidden") {
      this.closedKey = "";
      this.updateClosed();
    }
  }

  private syncBatteryVisibility() {
    if (this.activityActive) {
      this.batteryEl.style.opacity = "0";
      this.batteryEl.style.display = "none";
      this.batteryEl.classList.add("hidden");
      this.islandEl.classList.remove("has-battery");
      return;
    }

    const showBattery = resolveShowBattery(State.settings);
    const showPct = this.effectiveShowBatteryPercentage();
    const style = closedIsland(State.settings.closedIsland);
    const hasBattery = BatteryMonitor.getState().hasBattery;

    // 1. Closed notch (e.g. 01:09 AM): ZERO battery, perfectly clean time pill.
    const isClosedNotchActive = State.mode === "hidden" && style !== "mochi";

    // Text in closed notch only suppresses the battery if text is ACTUALLY being displayed in the closed pill
    const hasVisibleClosedText =
      (State.mode === "hidden" || this.collapsed) &&
      (this.closedText.textContent?.trim().length ?? 0) > 0 &&
      this.closedEl.classList.contains("on");

    // 2. The notch where Mochi is:
    //    - In compact mode (State.mode === "compact"): Mochi is ALWAYS in the notch on the left.
    //    - In resting mode when style === "mochi": Mochi is in the notch on the left.
    //    In this notch, dynamic battery level and charging status appear on the right when hardware battery exists.
    const isMochiInNotch =
      State.mode === "compact" || (State.mode === "hidden" && style === "mochi");

    const hasActiveNotchBanner =
      GlobalNotifications.active() != null || GlobalWelcomeMessages.active() != null;

    const batteryVisible =
      !this.activityActive &&
      !hasActiveNotchBanner &&
      showBattery &&
      hasBattery &&
      isMochiInNotch &&
      !isClosedNotchActive &&
      !hasVisibleClosedText &&
      State.mode !== "expanded" &&
      !this.visualTucked;

    this.batteryEl.style.opacity = batteryVisible ? "1" : "0";
    this.batteryEl.style.display = batteryVisible ? "flex" : "none";
    this.batteryEl.classList.toggle("hidden", !batteryVisible);
    this.islandEl.classList.toggle("has-battery", batteryVisible);

    if (batteryVisible) {
      updateBatteryElement(this.batteryEl, BatteryMonitor.getState(), showPct);
    }
  }

  // ── Input ───────────────────────────────────────────────────────────────────

  private wireInput() {
    // Folded, the window is only the closed island (or the wake strip): the
    // pointer coming onto it is all there is to hear, and it wakes the island.
    const wake = () => {
      Sound.resume();
      if (State.mode === "hidden") this.enterHoverFromPointer();
    };
    this.wakeStrip.addEventListener("mouseenter", wake);
    this.root.addEventListener("mouseover", () => {
      if (this.collapsed && State.mode === "hidden") wake();
    });

    this.tuckEl.addEventListener("mouseenter", () => {
      this.enterHoverFromPointer();
    });
    this.tuckEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.wasInIsland = true;
      this.fsm.mouseEntered();
      this.fsm.forceHome();
      this.expand(this.openingView());
    });

    this.closedEl.addEventListener("click", (e) => {
      const welcome = GlobalWelcomeMessages.active();
      if (welcome) {
        e.stopPropagation();
        GlobalWelcomeMessages.dismiss();
        return;
      }
      const notif = GlobalNotifications.active();
      if (notif) {
        e.stopPropagation();
        if (notif.app.toLowerCase().includes("whatsapp")) {
          void Bridge.whatsappOpenApp();
        }
        GlobalNotifications.dismiss();
      }
    });

    this.islandEl.addEventListener("mousedown", (e) => {
      Sound.resume();
      State.lastActivity = performance.now();
      if (this.activityActive) {
        return;
      }
      if (State.mode === "hidden" && GlobalWelcomeMessages.active()) {
        GlobalWelcomeMessages.dismiss();
        e.stopPropagation();
        return;
      }
      if ((State.mode === "hidden" || State.mode === "compact") && GlobalNotifications.active()) {
        const notif = GlobalNotifications.active();
        if (notif?.app.toLowerCase().includes("whatsapp")) {
          void Bridge.whatsappOpenApp();
        }
        GlobalNotifications.dismiss();
        e.stopPropagation();
        return;
      }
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
        if (this.onboardingActive) return;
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

    if (this.activityActive) {
      this.ensureRunning();
      return;
    }

    // Windows sends no cursor position with an OLE drag, so the drop sequence is
    // fed from the Win32 cursor poll instead — it runs throughout the drag.
    if (UploadSeq.isActive && !UploadSeq.dropped) {
      UploadSeq.updateCursor(State.mouseInIsland.x, State.mouseInIsland.y);
      this.updateDropTarget(State.mouseInIsland.x, State.mouseInIsland.y);
    }

    const vw = window.innerWidth > 0 ? window.innerWidth : PANEL_W;
    const vh = window.innerHeight > 0 ? window.innerHeight : PANEL_H;
    const hitRect = computePanelSpaceRect({
      collapsed: this.collapsed,
      idleHidden: false,
      isTauri: IS_TAURI,
      viewportW: vw,
      w: rect.w,
      topOffset: rect.y,
      h: rect.h,
    });
    // Guard against coordinate-frame skew while WM_SIZE is still expanding from 52x9 -> 720x320.
    const envelopeExpanding = this.windowEnvelope === "expanding" && IS_TAURI && !isPanelViewportExpanded(vw, vh);
    const inIsland = isPointInHoverEnvelope(x, y, hitRect, { bridgeTopEdge: true });

    // Recorded before the state machine hears of it: a transition it makes
    // right away (open on hover) reads where the pointer is, and must not see
    // the pointer as still outside.
    const wasIn = this.wasInIsland;
    if (envelopeExpanding && x < -1000) {
      this.ensureRunning();
      return;
    }
    this.wasInIsland = inIsland;
    if (inIsland && !wasIn) {
      if (this.fsm.state === "coucou") this.greeting.hover();
      this.enterHoverFromPointer();
    }
    if (!inIsland && wasIn) {
      if (envelopeExpanding && performance.now() - this.lastHoverEnterAt < 100) {
        this.wasInIsland = true;
        this.ensureRunning();
        return;
      }
      this.fsm.mouseLeft();
      if (State.settings.smartNotch && State.foregroundMaximized) {
        this.scheduleUnhoverTuck(480);
      }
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

  /** The greeting, onboarding, and drop sequence own Mochi here. */
  private canDragOut(): boolean {
    if (State.mode === "hidden" || !this.desktop.canPickUp()) return false;
    return !(State.mode === "expanded" && (State.view === "greeting" || State.view === "onboarding" || this.uploadActive));
  }

  private isBotHit(x: number, y: number): boolean {
    // Out on the desktop, the island's Mochi is invisible: nothing to hit.
    if (State.mochiOnDesktop) return false;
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
    if (!this.avatarLifecycle.canRender()) return;
    this.running = true;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
  }

  /**
   * Resets avatar geometry, clears cached metrics, resets stuck inline styles,
   * and triggers an authoritative rendering restart.
   */
  recoverAvatar(reason: string) {
    console.warn(`[Island] Recovering avatar: ${reason}`);
    this.avatarLifecycle.recover(() => {
      // 1. Sanitize spring coordinates to valid targets if poisoned
      const defaultCx = State.mode === "hidden" ? 28 : 40;
      const defaultCy = 16;
      const defaultSize = State.mode === "hidden" ? 30 : 33.3;

      if (!Number.isFinite(this.botCx.value) || !Number.isFinite(this.botCx.target)) {
        this.botCx.set(defaultCx);
      }
      if (!Number.isFinite(this.botCy.value) || !Number.isFinite(this.botCy.target)) {
        this.botCy.set(defaultCy);
      }
      if (!Number.isFinite(this.botSize.value) || !Number.isFinite(this.botSize.target) || this.botSize.value <= 0) {
        this.botSize.set(defaultSize);
      }

      // 2. Clear canvas metrics cache to force re-dimensioning and context reset
      this.canvasPx = 0;
      this.canvasH = 0;
      this.canvasDpr = 0;

      // 3. Reset any stuck inline styles
      if (!this.transferActive) {
        this.botCanvas.style.display = "";
        this.botCanvas.style.visibility = "";
        this.botGlow.style.display = "";
      }

      // 4. Force state machine targets and resume loop
      this.running = false;
      this.updateBotTargets();
      this.ensureRunning();
    });
  }

  /**
   * Watchdog check executed periodically to detect and auto-heal stuck states.
   */
  checkAvatarHealth() {
    if (this.transferActive || State.mochiOnDesktop) return;

    const corruptMath =
      !Number.isFinite(this.botCx.value) ||
      !Number.isFinite(this.botCy.value) ||
      !Number.isFinite(this.botSize.value);

    if (corruptMath) {
      this.recoverAvatar("corrupt-math");
      return;
    }

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    const bannerAllowed = !this.onboardingActive && State.mode !== "expanded";
    const welcome = bannerAllowed ? GlobalWelcomeMessages.active() : null;
    const notif = bannerAllowed ? GlobalNotifications.active() : null;
    const style = closedIsland(State.settings.closedIsland);
    const shouldBeVisible =
      !this.visualTucked &&
      !greetingActive &&
      !this.uploadActive &&
      !this.activityActive &&
      notif == null &&
      (State.mode !== "hidden" || welcome != null || style === "mochi");

    const w = Math.max(1, Math.round(Number.isFinite(this.botSize.value) && this.botSize.value > 0 ? this.botSize.value : 30));
    const expectedHCss = State.mode === "hidden" ? Math.round(w * 0.88) : w + BOT_OVERHANG;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const expectedHBitmap = Math.round(expectedHCss * dpr);

    if (
      shouldBeVisible &&
      (this.botCanvas.style.opacity === "0" ||
        this.botCanvas.style.display === "none" ||
        this.botCanvas.style.visibility === "hidden" ||
        this.botCanvas.width === 0 ||
        this.botCanvas.height === 0 ||
        this.canvasH !== expectedHCss ||
        Math.abs(this.botCanvas.height - expectedHBitmap) > 1)
    ) {
      this.canvasPx = 0;
      this.canvasH = 0;
      this.botCanvas.style.display = "";
      this.botCanvas.style.visibility = "";
      this.updateBotTargets();
      this.ensureRunning();
    }

    if (!this.running && this.engine.busy && this.avatarLifecycle.canRender()) {
      this.ensureRunning();
    }
  }

  private frame = (nowMs: number) => {
    try {
      this.avatarLifecycle.onFrameStart();
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrame) / 1000));
      this.lastFrame = nowMs;

      this.width.step(dt, nowMs);
      this.height.step(dt, nowMs);
      this.radius.step(dt, nowMs);
      this.topOffset.step(dt, nowMs);
      this.topRadius.step(dt, nowMs);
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
        this.width.animating ||
        this.height.animating ||
        this.radius.animating ||
        this.topOffset.animating ||
        this.topRadius.animating;
      const botMoving = !this.botCx.settled || !this.botCy.settled || !this.botSize.settled;
      // Closed, only the folding — and Mochi reaching his place in the closed island.
      // A cursor that just moved off the island (Linux on X11): a few frames more,
      // so the eyes glide to it instead of jumping one frame per mouse move.
      const following = nowMs < this.followUntil;
      const welcome = GlobalWelcomeMessages.active();
      const busy = State.mode === "hidden"
        ? settling || following || welcome != null || (closedIsland(State.settings.closedIsland) === "mochi" &&
          (botMoving || nowMs < this.closedAwakeUntil))
        : settling ||
          !this.botCx.settled || !this.botCy.settled || !this.botSize.settled ||
          greetingActive || this.engine.busy || UploadSeq.isActive || viewAnimating || following;

      this.avatarLifecycle.onFrameSuccess();

      if (busy && this.avatarLifecycle.canRender()) {
        requestAnimationFrame(this.frame);
      } else {
        this.running = false;
        Sound.idle();
      }
    } catch (err) {
      console.error("[Island] Unhandled animation frame error:", err);
      this.running = false; // CRITICAL: NEVER LEAVE this.running STUCK AT TRUE!
      const shouldRecover = this.avatarLifecycle.onFrameError(err);
      if (shouldRecover) {
        this.recoverAvatar("frame-error");
      }
    }
  };

  private updateBotTargets() {
    let p = botPosition(State.mode, State.view, this.height.value, State.uploadProgress);
    if (State.mode === "expanded" && State.view === "overview" && State.focusTask?.id === WHATSAPP_ID) {
      p = { cx: 68, cy: 141, diameter: 58, opacity: 1 };
    }
    const closedBannerAllowed = !this.onboardingActive && State.mode !== "expanded";
    const welcome = closedBannerAllowed ? GlobalWelcomeMessages.active() : null;
    const notif = closedBannerAllowed ? GlobalNotifications.active() : null;
    const style = closedIsland(State.settings.closedIsland);

    if (notif != null) {
      // Active notification in closed notch: Mochi is completely hidden; notification is pure and centered
      p = { cx: Math.round(this.closedW / 2), cy: Math.round(this.closedH / 2), diameter: 0, opacity: 0 };
    } else if (welcome != null) {
      // Active welcome companion message: dynamically aligned with dedicated .bot-slot
      const isIsland = this.isIslandStyle;
      const botD = isIsland ? 20 : 18;
      let botCx: number | null = null;
      let botCy: number | null = null;

      if (this.closedBotSlot && this.closedBotSlot.isConnected) {
        const slotRect = this.closedBotSlot.getBoundingClientRect();
        const islandRect = this.islandEl.getBoundingClientRect();
        if (slotRect.width > 0 && slotRect.height > 0 && islandRect.width > 0 && islandRect.height > 0) {
          botCx = Math.round(slotRect.left - islandRect.left + slotRect.width / 2);
          botCy = Math.round(slotRect.top - islandRect.top + slotRect.height / 2);
        }
      }

      if (botCx == null || !Number.isFinite(botCx) || botCy == null || !Number.isFinite(botCy)) {
        // Analytical fallback: exact center of slot in unified group
        const textToShow = this.closedText.textContent ?? "";
        const textW = textToShow.length > 0 ? this.measureTextWidth(textToShow, isIsland) : 0;
        const groupW = textW + 20 + 8;
        const pad = isIsland ? 20 : 16;
        const availableW = Math.max(0, this.closedW - pad * 2);
        const actualGroupW = Math.min(availableW, groupW);
        const groupLeft = Math.round((this.closedW - actualGroupW) / 2);
        botCx = botCx != null && Number.isFinite(botCx) ? botCx : groupLeft + 10;
        botCy = botCy != null && Number.isFinite(botCy) ? botCy : Math.round(this.closedH / 2);
      }

      p = { cx: botCx, cy: botCy, diameter: botD, opacity: 1 };
    } else if (State.mode === "hidden") {
      const isIsland = this.isIslandStyle;
      const showBattery = resolveShowBattery(State.settings);
      const hasBattery = BatteryMonitor.getState().hasBattery;
      const hasVisibleClosedText = (this.closedText.textContent ?? "").trim().length > 0 && this.closedEl.classList.contains("on");
      const batteryVisibleInClosed = showBattery && hasBattery && style === "mochi" && !hasVisibleClosedText && !this.isSmartTucked;
      const botD = isIsland ? 20 : 18;
      const botCy = Math.round(this.height.value / 2);
      let botCx: number;

      if (style === "mochi") {
        if (batteryVisibleInClosed) {
          // Mochi on the left with generous clearance before the battery indicator
          botCx = isIsland ? 28 : 24;
        } else {
          // Only Mochi shown: centered in the resting notch, as on a Mac without a notch
          botCx = Math.round(this.closedW / 2);
        }
        p = { cx: botCx, cy: botCy, diameter: botD, opacity: 1 };
      } else {
        // All other closed conditions (datetime, time, claude, music, coucoudoro, empty, hidden):
        botCx = isIsland ? 22 : 18;
        p = { cx: botCx, cy: botCy, diameter: botD, opacity: 0 };
      }
    }
    if (this.visualTucked) {
      p = { ...p, opacity: 0 };
    }
    // Under GNOME's panel there is no notch to hide the top of his head: sized
    // for the Mac's notch, he showed cut flat at the screen edge. Whole here.
    if (State.mode === "compact" && this.topPanel > 0) {
      p = { ...p, diameter: COMPACT_BOT_D_PANEL };
    }
    if (Number.isFinite(p.cx)) this.botCx.target = p.cx;
    if (Number.isFinite(p.cy)) this.botCy.target = p.cy;
    if (Number.isFinite(p.diameter) && p.diameter > 0) this.botSize.target = p.diameter / 0.6;

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    // The drop canvas draws its own Mochi; two of them would overlap. Out on the
    // desktop, he isn't here at all.
    const away = State.mochiOnDesktop;
    const visible = p.opacity > 0 && !greetingActive && !this.uploadActive && !away && !this.transferActive;
    this.botCanvas.style.opacity = visible ? "1" : "0";

    if (this.activityActive) {
      this.botCanvas.style.opacity = "0";
      this.botCanvas.style.display = "none";
      this.botCanvas.style.visibility = "hidden";
      this.botGlow.style.display = "none";
      this.botGlow.style.opacity = "0";
      this.botGlow.style.visibility = "hidden";
      return;
    }

    if (!this.visualTucked && State.mode === "expanded" && State.view !== "uploading" && !greetingActive && !this.uploadActive && !away) {
      const d = p.diameter;
      const color = glowColor(State.effectiveState, this.engine.outfit); // a skin gives its own
      this.botGlow.style.display = "block";
      this.botGlow.style.visibility = "visible";
      this.botGlow.style.width = `${d * 2.2}px`;
      this.botGlow.style.height = `${d * 2.2}px`;
      this.botGlow.style.left = `${this.botCx.value - d * 1.1}px`;
      this.botGlow.style.top = `${this.botCy.value - d * 1.1}px`;
      this.botGlow.style.background = `radial-gradient(circle, ${color} 0%, transparent 62%)`;
      this.botGlow.style.opacity = String(botGlowOpacity(State.effectiveState));
    } else {
      this.botGlow.style.display = "none";
      this.botGlow.style.opacity = "0";
      this.botGlow.style.visibility = "hidden";
    }
  }

  private drawBot(dt: number) {
    if (this.activityActive) {
      return;
    }
    const rawSize = this.botSize.value;
    const size = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 30;
    const w = Math.max(1, Math.round(size));
    const isClosed = State.mode === "hidden";
    const hCss = isClosed ? Math.round(w * 0.88) : w + BOT_OVERHANG;
    const wCss = w + BOT_SIDE * 2;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const expectedW = Math.round(wCss * dpr);
    const expectedH = Math.round(hCss * dpr);
    // Drawn at the current ratio and mode height, so bitmap dimensions stay exact
    // when transitioning between closed (hCss = w * 0.88) and compact (w + BOT_OVERHANG).
    if (
      this.canvasPx !== w ||
      this.canvasH !== hCss ||
      this.canvasDpr !== dpr ||
      this.botCanvas.width !== expectedW ||
      this.botCanvas.height !== expectedH
    ) {
      this.canvasPx = w;
      this.canvasH = hCss;
      this.canvasDpr = dpr;
      this.botCanvas.width = expectedW;
      this.botCanvas.height = expectedH;
      this.botCanvas.style.width = `${wCss}px`;
      this.botCanvas.style.height = `${hCss}px`;
    }

    const rawCx = this.botCx.value;
    const rawCy = this.botCy.value;
    const cx = Number.isFinite(rawCx) ? rawCx : 24;
    const cy = Number.isFinite(rawCy) ? rawCy : 16;

    this.botCanvas.style.left = `${cx - wCss / 2}px`;
    this.botCanvas.style.top = isClosed
      ? `${Math.max(0, Math.round(cy - hCss / 2))}px`
      : `${cy - BOT_OVERHANG / 2 - hCss / 2}px`;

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
    this.engine.particleOverhang = isClosed ? 0 : BOT_OVERHANG;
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

    // Mochi gets sleepy after long hours with the agents, and fresh again after a break.
    this.engine.tiredness = GlobalWorkStreak.tiredness(Date.now());
    this.engine.update(dt);
    // Cleared in device pixels, the whole canvas. At a fractional scale (150 %)
    // the canvas is a whole number of pixels but `hCss * dpr` is not: clearing
    // in CSS units left the last row half-cleared, and whatever once passed
    // through it (a hat in a roll) piled up there into a coloured bar.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.botCanvas.width, this.botCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, BOT_SIDE * dpr, 0);
    ctx.save();
    try {
      this.engine.applyDance(ctx, w, hCss);
      this.engine.draw(ctx, w, hCss);
    } finally {
      ctx.restore();
    }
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
    return -Math.tanh((State.mouse.y - this.contentTop() - this.botCy.value) / 200);
  }

  private updateCountdown(nowMs: number) {
    // The state machine's own deadline, so the bar follows an auto-close delay
    // edited while the countdown runs.
    const dueAt = this.fsm.homeCollapseDueAt;
    if (this.transferActive || State.mode !== "expanded" || State.isPinned || this.onboardingActive || dueAt == null) {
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
    const target = this.targetSize();
    if (Math.abs(target.w - this.width.target) > 0.5 || Math.abs(target.h - this.height.target) > 0.5) {
      this.animateGeometry();
    }

    const showActivity = this.activityActive;
    this.activityHostEl.classList.toggle("active", showActivity);
    this.activityHostEl.style.display = showActivity ? "flex" : "none";
    this.activityHostEl.style.opacity = showActivity ? "1" : "0";
    this.activityHostEl.style.pointerEvents = showActivity ? "auto" : "none";

    if (showActivity) {
      this.contentEl.style.display = "none";
      this.contentEl.style.visibility = "hidden";
      this.contentEl.style.opacity = "0";
      this.contentEl.style.pointerEvents = "none";
      this.header.el.style.display = "none";
      this.header.el.style.visibility = "hidden";
      this.header.el.style.opacity = "0";
      this.header.el.style.pointerEvents = "none";
      this.closedEl.classList.remove("on");
      this.closedEl.style.display = "none";
      this.compactTimer.style.display = "none";
      this.compactPlan.style.display = "none";
      this.batteryEl.style.display = "none";
      this.batteryEl.style.opacity = "0";
      this.batteryEl.style.visibility = "hidden";
      this.clockEl.style.display = "none";
      this.botCanvas.style.display = "none";
      this.botCanvas.style.visibility = "hidden";
      this.botCanvas.style.opacity = "0";
      this.greetingCanvas.style.display = "none";
      this.greetingCanvas.style.visibility = "hidden";
      this.greetingCanvas.style.opacity = "0";
      this.botGlow.style.display = "none";
      this.botGlow.style.visibility = "hidden";
      this.botGlow.style.opacity = "0";
      this.miniGrid.style.display = "none";
      this.countdown.style.width = "0px";
      return;
    }

    // Clear any inline display: none overrides from previous transfer or call
    this.botCanvas.style.display = "";
    this.botCanvas.style.visibility = "";
    this.greetingCanvas.style.display = "";
    this.greetingCanvas.style.visibility = "";
    this.botGlow.style.display = "";
    this.botGlow.style.visibility = "";
    this.closedEl.style.display = "";
    this.batteryEl.style.display = "";
    this.batteryEl.style.opacity = "";
    this.batteryEl.style.visibility = "";
    this.clockEl.style.display = "";
    this.miniGrid.style.display = "";
    this.compactTimer.style.display = "";
    this.compactPlan.style.display = "";
    this.syncBatteryVisibility();

    const expanded = State.mode === "expanded";
    const greetingActive = expanded && State.view === "greeting";
    const onboardingActive = expanded && State.view === "onboarding";

    const live = expanded && !greetingActive;
    this.islandEl.classList.toggle("expanded", expanded);
    this.islandEl.classList.toggle("onboarding-mode", onboardingActive);
    this.contentEl.style.display = live ? "flex" : "none";
    this.contentEl.style.visibility = live ? "visible" : "hidden";
    this.contentEl.style.opacity = live ? "1" : "0";
    // While the drop sequence owns the body its buttons are painted on the canvas
    // underneath, so only the header may keep taking clicks up here.
    this.contentEl.style.pointerEvents = live && !this.uploadActive ? "auto" : "none";
    const showHeader = live && !onboardingActive;
    this.header.el.style.display = showHeader ? "flex" : "none";
    this.header.el.style.visibility = showHeader ? "visible" : "hidden";
    this.header.el.style.opacity = showHeader ? "1" : "0";
    this.header.el.style.pointerEvents = showHeader ? "auto" : "none";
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

    // Active agents mini grid: removed from notch per user request.
    this.miniGrid.style.display = "none";
    this.miniGrid.style.opacity = "0";

    // Compact Coucoudoro focus timer: shown in that position when timer is on and no banner owns the notch
    const ctrl = CoucoudoroController.shared;
    const isTimerOn = ctrl.snapshot.phase !== "idle";
    const showCompactTimer = State.mode === "compact" && isTimerOn && !this.hasActiveClosedBanner();

    this.compactTimer.style.display = showCompactTimer ? "inline-flex" : "none";
    this.compactTimer.style.opacity = showCompactTimer ? "1" : "0";
    this.compactTimer.style.pointerEvents = showCompactTimer ? "auto" : "none";
    if (showCompactTimer) {
      const snap = ctrl.snapshot;
      const themeColor = snap.paused ? COUCOUDORO_AMBER : (snap.phase === "rest" ? COUCOUDORO_MINT : COUCOUDORO_BLUE);
      this.compactTimer.style.setProperty("--cd-accent", themeColor);
      this.compactTimerDot.className = `compact-timer-dot${snap.paused ? " paused" : (snap.phase === "rest" ? " rest" : "")}`;
      this.compactTimerLabel.textContent = ctrl.clock();
    }

    // Compact Claude plan indicator: removed from notch per user request
    this.compactPlan.style.display = "none";
    this.compactPlan.style.opacity = "0";
    this.compactPlan.style.pointerEvents = "none";

    this.syncBatteryVisibility();
    this.updateClock();

    syncMiniBotStates(State.tasks);
    this.engine.setState(State.effectiveState);
  }

  /** Medium notch and closed notch time updates: updates the clean clock on the right. */
  private updateClock() {
    this.updateClosed();
    this.checkAvatarHealth();
    this.clockEl.style.opacity = "0";
    this.clockEl.style.display = "none";
  }

  /** Applies settings coming from Rust at boot. */
  applySettings() {
    // The closed island may have changed: what it shows, or whether it shows.
    this.closedKey = "";
    this.updateClosed();
    this.updateBotTargets();

    const currentStyle = resolveNotchStyle(State.settings);
    const currentVis = State.settings.visibility;
    const currentSmart = State.settings.smartNotch;
    const currentScale = resolveNotchScale(State.settings);
    const currentClosed = State.settings.closedIsland;
    const currentShowBattery = resolveShowBattery(State.settings);
    const currentShowPct = this.effectiveShowBatteryPercentage();

    const appearanceChanged =
      this.prevNotchStyle !== undefined &&
      (this.prevNotchStyle !== currentStyle ||
        this.prevVisibility !== currentVis ||
        this.prevSmartNotch !== currentSmart ||
        this.prevNotchScale !== currentScale ||
        this.prevClosedIsland !== currentClosed ||
        this.prevShowBattery !== currentShowBattery ||
        this.prevShowBatteryPct !== currentShowPct);

    this.prevNotchStyle = currentStyle;
    this.prevVisibility = currentVis;
    this.prevSmartNotch = currentSmart;
    this.prevNotchScale = currentScale;
    this.prevClosedIsland = currentClosed;
    this.prevShowBattery = currentShowBattery;
    this.prevShowBatteryPct = currentShowPct;

    if (this.height.value === 0) {
      const isIsland = this.isIslandStyle;
      const top = this.isSmartTucked ? 0 : (isIsland ? 10 : 0);
      const topR = this.isSmartTucked
        ? 0
        : isIsland
          ? (State.mode === "expanded" ? 28 : Math.round(CLOSED_ISLAND_H / 2))
          : 0;
      this.topOffset.jump(top);
      this.topRadius.jump(topR);
    }

    // If an appearance change occurred while the island was open (or in auto-close countdown),
    // fold immediately back to resting mode so the user sees the new appearance on screen instantly.
    if (appearanceChanged && State.mode !== "hidden" && !this.onboardingActive) {
      this.fsm.forceHidden();
    } else {
      this.animateGeometry();
      if (this.startupPhase === "operational") {
        if (this.collapsed && State.mode === "hidden" && !this.activityActive) {
          this.sendCollapsedSize();
        }
      }
    }

    this.scheduleClosedLife();
    const outfitChanged = this.prevOutfit !== undefined && this.prevOutfit !== State.settings.mochiOutfit;
    this.prevOutfit = State.settings.mochiOutfit;
    if (outfitChanged && State.mode === "hidden") {
      this.closedAwakeUntil = Math.max(this.closedAwakeUntil, performance.now() + 800);
    }
    Sound.setEnabled(State.settings.soundEnabled);
    Sound.setVolume(State.settings.soundVolume);
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    this.dirty = true;
    this.ensureRunning();
    State.notify();
    // ponytail: one timer for the life of the window; a minute is the clock's finest tick.
    if (this.clockTimer == null) {
      this.clockTimer = window.setInterval(() => this.updateClock(), 10_000);
      (this.clockTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  /** Foreground window maximized / fullscreen state changed (Smart Notch). */
  private onForegroundStateChange(isMaximized: boolean, _isDesktop: boolean, app: string | null) {
    const changed = State.foregroundMaximized !== isMaximized || State.foregroundApp !== app;
    State.foregroundMaximized = isMaximized;
    State.foregroundApp = app;
    ContextIntelligence.recordForegroundApp(app);
    const smartActive =
      State.settings.visibility === "smart" || (State.settings.visibility == null && State.settings.smartNotch);
    if (changed && smartActive && State.mode !== "expanded") {
      this.transitionTracker.bumpEpoch();
      this.dirty = true;
      this.closedKey = "";
      this.syncClosedLayout();
      this.updateBotTargets();
      this.ensureRunning();
      if (this.isSmartTucked && State.mode === "compact" && !this.wasInIsland && !this.fsm.pinned && !this.activityActive) {
        this.fsm.forceHidden();
      } else {
        this.animateGeometry(this.isSmartTucked);
        if (this.collapsed && State.mode === "hidden" && !this.activityActive) this.sendCollapsedSize();
      }
      State.notify();
    }
  }

  get panelSize() {
    return { w: PANEL_W, h: PANEL_H };
  }

  get chatHeight() {
    return chatPromptHeight(State.chatHistory.length, State.chatPicking);
  }
}
