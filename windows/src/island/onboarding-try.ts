// The onboarding's « try it » card (Mac: OnboardingCenter.showPretendApproval):
// once an agent is plugged in, the Coucou window asks the island to show what a
// request looks like — the real approval card, with Allow and Deny, but nothing
// waits behind it. Its answer goes back to the window, never to an agent, and
// never to a phone. A real request on screen always wins: no pretend one on top.

import { emitToWindow, onEvent } from "../core/bridge";
import type { BotStateName } from "../core/layout";
import { Sound } from "../core/sound";
import { State, type ApprovalInfo } from "../core/state";

/** The Coucou window, where the onboarding runs (lib.rs HUB_LABEL). */
const HUB = "settings";

export const TRY_EVENTS = {
  /** window → island: show the card. */
  show: "onboarding-try",
  /** window → island: take it away (the page was left). */
  clear: "onboarding-try-clear",
  /** island → window: whether it came up (false: a real request is there). */
  shown: "onboarding-try-shown",
  /** island → window: "allow" or "deny". */
  answered: "onboarding-try-answered",
} as const;

/** The request id of the card nothing waits behind. */
export const PRETEND_REQUEST = "onboarding_try";

export function isPretend(info: { requestId: string } | null | undefined): boolean {
  return info?.requestId === PRETEND_REQUEST;
}

/** The card: Claude Code wanting to run a harmless command, under the main pill. */
export function pretendApproval(pillId: string): ApprovalInfo {
  return { requestId: PRETEND_REQUEST, sessionId: "onboarding_session", pillId, tool: "Bash", command: 'echo "Coucou!"' };
}

/** What the island has to do for it. */
export interface TryHost {
  alert(view: "approval"): void;
  closeApproval(): void;
}

/** How the main pill's Mochi was before the card, to put him back after it. */
let before: { pill: string; state: BotStateName } | null = null;

/** Shows the card; false when a real request is waiting. */
export function showPretend(host: TryHost): boolean {
  if (State.pendingApproval || State.approvalQueue.length > 0) return false;
  const pill = State.mainPillId;
  before = { pill, state: State.tasks.find((t) => t.id === pill)?.state ?? "idle" };
  Sound.play("approval");
  State.beginApproval(pretendApproval(pill));
  State.updateTask(pill, "approval");
  host.alert("approval");
  return true;
}

/** The card goes, answered or not; the main pill's Mochi is as he was. */
function close(host: TryHost) {
  host.closeApproval();
  if (before) State.updateTask(before.pill, before.state);
  before = null;
}

/** Allow, Deny or Answer in terminal on the card: the window hears it, nothing else does. */
export function pretendAnswered(host: TryHost, decision: "allow" | "deny") {
  close(host);
  void emitToWindow(HUB, TRY_EVENTS.answered, decision);
}

export async function registerOnboardingTry(host: TryHost) {
  await onEvent<null>(TRY_EVENTS.show, () => {
    void emitToWindow(HUB, TRY_EVENTS.shown, showPretend(host));
  });
  await onEvent<null>(TRY_EVENTS.clear, () => {
    if (isPretend(State.pendingApproval)) close(host);
  });
}
