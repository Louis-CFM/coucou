/**
 * The English skill-pattern prompts, used when the brain's language is not French. Same rules and
 * the same JSON keys ("patterns", "nom", "groupes", "membres"…) as the French ones in patterns.ts:
 * the parsers read those keys.
 */
import type { SkillPattern } from "./patterns.js";

interface PatternItem { date: string; titre: string; demande: string }

export function buildPatternPromptEn(
  marker: string,
  projet: string,
  items: PatternItem[],
  minConversations: number,
  filesText?: string,
  skills?: { name: string; description: string }[],
): string {
  const lines = items.map((it, i) => `[${i}] ${it.date} | ${it.titre} | ${it.demande}`).join("\n");
  const files = filesText ? `\nAnd here is what the project's files contain (excerpts):\n\n${filesText}\n` : "";
  const known = skills?.length
    ? `\nSkills and commands they ALREADY have (don't suggest a task one of them already does):\n${skills.slice(0, 60).map(s => `- ${s.name}: ${s.description}`).join("\n")}\n`
    : "";
  return `${marker}
Here are a user's conversations with Claude, in their project "${projet}".
Each line: [number] date | title | what they asked at the start.

${lines || "(no conversation kept)"}
${files}${known}
Find the TASKS they do again and again that could become a Claude skill (a procedure described once
and replayed by giving just the input). A task counts if:
- the same kind of request comes back in at least ${minConversations} conversations, or
- the files show a routine they do by hand: a release checklist in CLAUDE.md, a script run every
  time, steps CLAUDE.md asks for on every change. Then cite the files in "fichiers", with exactly the
  name given above (e.g. "CLAUDE.md", "scripts/release.sh").
Examples of good patterns: "Recreate a Reel in my style from an existing Reel", "Write the X
description of a Reel", "Prepare a release of the app". Not topics or project names, not a feature of
the project, not one-off questions, not plain discussion. Ignore conversations started by a program
rather than by them: automatic prompts asking for JSON, summary extraction, tool tests (read a file,
list a folder).

Answer in JSON, every text in English:
{"patterns":[{"nom":"starts with a verb, 60 characters max","description":"one sentence: what they do each time","conversations":[numbers],"fichiers":["file names"]}]}
At most 5 patterns, most frequent first. If nothing really repeats: {"patterns":[]}.`;
}

export function buildMergePromptEn(marker: string, list: SkillPattern[]): string {
  const lines = list.map((p, i) => `[${i}] ${p.nom} — ${p.description} (${p.projet}, ${p.count} times${p.sources?.length ? ", files: " + p.sources.join(", ") : ""})`).join("\n");
  return `${marker}
Here are tasks a user regularly asks Claude for, found project by project:

${lines}

Group the ones that are THE SAME task (same input, same expected result), even when they come from
different projects or are worded differently. Don't group two tasks that are merely related. Drop the
ones that are not a task the user does themselves (a program, a tool test, an automatic extraction).

Answer in JSON, every text in English:
{"groupes":[{"nom":"starts with a verb, 60 characters max","description":"one sentence","membres":[numbers]}]}
Each number kept appears in one group only; a task on its own forms its own group.`;
}

export function buildSkillPromptEn(marker: string, pattern: SkillPattern, material: string): string {
  return `${marker}
A user regularly does the same task with Claude: "${pattern.nom}" (${pattern.description}),
in their project "${pattern.projet}"${pattern.count ? `, ${pattern.count} times` : ""}${pattern.sources?.length ? ` (also seen in: ${pattern.sources.join(", ")})` : ""}.
Here are the project's files, then their latest conversations about this task, newest first:

${material}

Write the Claude Code skill that does this task the way they expect, so they only have to give the input.
Take everything from these conversations and the project's files: what they provide each time, the
steps, their preferences and corrections (what they asked again, refused or had redone), the format of
the result. When the files give the real commands or scripts, use them as they are. Invent nothing that
isn't in the conversations. No secret, no key, no personal path.
Their habits change: when two conversations disagree, the newest wins, and you write only the current
rule. Write no link, URL, domain name or @ that doesn't appear exactly, letter for letter, in their
messages (MOI); when in doubt, leave it out.

Format (Markdown), in English:
---
name: name-in-kebab-case
description: one sentence saying WHEN to use this skill (200 characters max)
---
# Title
## When to use it
## What to give me
## Steps
## My preferences
## Avoid
## Example

Answer in JSON: {"name":"name-in-kebab-case","markdown":"the full SKILL.md"}`;
}
