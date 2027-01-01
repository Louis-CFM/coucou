// The team lead: you give your Mochis a mission ("prepare the release"), Claude picks which of them
// do it and in what order, you see the plan, and on your click they run one after the other, each
// one reading the mission and what the ones before it wrote.

import type { BrainConfig } from "./config.js";
import { extractJson, type Llm } from "./patterns.js";
import { INTERNAL_MARKER } from "./digest.js";
import { loadMochis, runMochi, type Mochi, type RunOpts } from "./mochis.js";

export interface TeamStep {
  id: string;
  /** Why this Mochi, in one short sentence */
  why: string;
}

export interface TeamPlan {
  steps: TeamStep[];
  /** What the lead says about the plan, or why nobody fits */
  note: string;
}

const fr = (config: BrainConfig) => (config.language ?? "fr").toLowerCase().startsWith("fr");

/** The Mochis a mission can use: the ones that run on a click (not mail, not Prod Watch, not a
 *  lead), all of them or one team's. */
export function teamMembers(config: BrainConfig, team?: string): Mochi[] {
  return loadMochis(config).filter(m => m.kind !== "mail" && m.kind !== "watch" && !m.lead && (!team || m.team === team));
}

/** The lead of a team, if it has one. */
export function teamLead(config: BrainConfig, team?: string): Mochi | undefined {
  return team ? loadMochis(config).find(m => m.lead && m.team === team) : undefined;
}

export function buildTeamPrompt(goal: string, members: Mochi[], french: boolean): string {
  const list = members.map(m => {
    const what = m.kind === "repo" ? (m.tools === "write" ? "code: can change files and propose a PR" : "code: reads the repository, writes a report or review")
      : "memory: writes from the user's projects and conversations";
    return `- id: ${m.id} | ${m.name} | ${what}${m.repo ? ` | repository ${m.repo.split("/").pop()}` : ""}${m.enabled ? "" : " | off"}\n  ${m.instructions.replace(/\s+/g, " ").slice(0, 280)}`;
  }).join("\n");
  return `${INTERNAL_MARKER}
You lead a small team of agents called Mochis. The user gives the team a mission:
"${goal}"

The Mochis:
${list}

Pick the Mochis that serve this mission, in the order they should run: each one reads the mission and what the ones before it wrote. Pick only the ones that really help (one is fine, at most 5). If none fits, return no steps and say in the note what kind of Mochi would.

Answer in JSON only${french ? ", the texts in French" : ""}:
{"steps":[{"id":"…","why":"one short sentence"}],"note":"one short sentence about the plan"}`;
}

export function parseTeamPlan(reply: string, members: Mochi[]): TeamPlan | null {
  const j = extractJson<{ steps?: unknown; note?: unknown }>(reply);
  if (!j) return null;
  const ids = new Set(members.map(m => m.id));
  const seen = new Set<string>();
  const steps: TeamStep[] = [];
  for (const s of Array.isArray(j.steps) ? j.steps : []) {
    const id = String((s as { id?: unknown })?.id ?? "");
    if (!ids.has(id) || seen.has(id)) continue;
    seen.add(id);
    steps.push({ id, why: String((s as { why?: unknown }).why ?? "").trim().slice(0, 200) });
    if (steps.length === 5) break;
  }
  return { steps, note: typeof j.note === "string" ? j.note.trim().slice(0, 300) : "" };
}

/** Claude makes the plan; nothing runs. */
export function planTeam(config: BrainConfig, goal: string, llm: Llm, team?: string): TeamPlan {
  const mission = goal.trim().slice(0, 1000);
  if (mission.length < 3) throw new Error(fr(config) ? "donne une mission à ton équipe" : "give your team a mission");
  const members = teamMembers(config, team);
  if (!members.length) throw new Error(fr(config) ? "ton équipe n'a pas encore de Mochi" : "your team has no Mochi yet");
  const plan = parseTeamPlan(llm(buildTeamPrompt(mission, members, fr(config)), "sonnet"), members);
  if (!plan) throw new Error(fr(config) ? "réponse de Claude illisible, réessaie" : "Claude's answer could not be read, try again");
  return plan;
}

export interface TeamRunStep { id: string; status: string; error?: string; file?: string; t?: string }

/** Runs the plan on a click: one Mochi after the other, each reading the mission and what came before. */
export function runTeam(config: BrainConfig, goal: string, ids: string[], opts: Pick<RunOpts, "llm" | "repoRun" | "sh"> = {}, team?: string): TeamRunStep[] {
  const french = fr(config);
  const members = new Map(teamMembers(config, team).map(m => [m.id, m]));
  const lead = teamLead(config, team);
  const out: TeamRunStep[] = [];
  const before: string[] = [];
  for (const id of ids) {
    const m = members.get(id);
    if (!m) { out.push({ id, status: "error", error: french ? "ce Mochi ne peut pas faire partie d'une mission" : "this Mochi can't be part of a mission" }); continue; }
    const text = [goal.trim(), ...before].join("\n\n");
    let r;
    try {
      r = runMochi(config, id, {
        ...opts, trigger: "team", alone: true,
        context: {
          title: lead ? (french ? `Ta mission, de la part de ${lead.name}` : `Your mission, from ${lead.name}`)
            : french ? "Ta mission, de la part du chef d'équipe" : "Your mission, from the team lead",
          text,
        },
      });
    } catch (e) {
      out.push({ id, status: "error", error: (e as Error).message.slice(0, 300) });
      continue;
    }
    out.push({ id, status: r.status, ...(r.error ? { error: r.error } : {}), ...(r.file ? { file: r.file } : {}), t: r.t });
    if (r.status === "ok" && r.output) {
      before.push(`## ${french ? `Ce que ${m.name} vient de faire` : `What ${m.name} just did`}\n${r.output.slice(0, 4000)}`);
    }
  }
  return out;
}
