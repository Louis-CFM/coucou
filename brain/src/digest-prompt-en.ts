/**
 * The English digest prompts, used when the brain's language is not French. Same rules and the
 * same JSON as the French ones in digest.ts. The enum values ("décision", "décidé", "✅"…) and
 * the JSON keys stay as they are: the parser and the stored memory depend on them.
 */

export const DIGEST_SYSTEM_PROMPT_EN =
  "Reply ONLY with valid JSON. No free text. No tool use. " +
  "Do not call any tool. Do not explore any file. " +
  "Your only output is the JSON asked for in the user message.";

export interface OpenElementHintEn {
  id: string;
  kind: string;
  statut: string | null;
  texte: string;
}

export function sessionLineEn(sessionDate: string, projectHint: string): string {
  return `You are analysing a Claude Code session from ${sessionDate} (likely project: ${projectHint}).`;
}

export function chunkNoteEn(index: number, total: number): string {
  return `\n⚠️ PART ${index + 1}/${total}: a long session split in parts. Extract ONLY the elements visible in THIS PART. Title and summary describe THIS PART only. The parts are merged afterwards.`;
}

function openElementsBlockEn(openElements: OpenElementHintEn[]): string {
  if (openElements.length === 0) return "";
  const lines = openElements.map(
    (e) =>
      `  {"id":"${e.id}","kind":"${e.kind}","statut":${e.statut ? `"${e.statut}"` : "null"},"texte":"${e.texte.slice(0, 100).replace(/"/g, "'")}"}`
  );
  return `\nOPEN ELEMENTS (unfinished tasks and active decisions of the project):
${lines.join("\n")}

If this session finishes a task, drops it, or corrects/replaces an active decision:
- Task done → add its ID to "taches_faites": ["<id>"]
- Task dropped → add to "taches_abandonnees": [{"id": "<id>", "raison": "why"}]
- Decision replaced/corrected → add to "remplacees": [{"id": "<old-id>", "par": null, "raison": "why"}]
REQUIRED: re-read every active decision in the list. If the session corrects its values (e.g. wrong rate → new rate), invalidates or replaces it → that decision MUST be in "remplacees". Never leave an active decision untouched when this session contradicts it.\n`;
}

export function buildDigestPromptEn(
  marker: string,
  text: string,
  sessionDate: string,
  projectHint: string,
  openElements: OpenElementHintEn[] = [],
  validProjects?: string[]
): string {
  const projectsBlock = validProjects && validProjects.length > 0
    ? `PROJECTS: choose ONLY from this list: [${validProjects.join(", ")}]. Domains available when no project fits: perso | admin-et-argent | achats | contenu-et-reseaux | freelance | apprentissage. Person pages: "people/<name>" (outside the project list).`
    : `PROJECTS: name every project slug the session touched (e.g. "coucou", "my-app"). Person pages: "people/<name>".`;
  return `${marker}
${sessionLineEn(sessionDate, projectHint)}
${openElementsBlockEn(openElements)}

TITLE: a title of at most 60 characters, precise and informative. GOOD titles: "brain/ TypeScript module: sessions + repos pipeline", "404 page, WebP, admin panel, analytics". Bad title: the first 60 characters of the summary cut mid-sentence.

${projectsBlock}

ELEMENTS: one element for each decision, notable fact, lesson, task, preference or measure.
Fields:
- kind: "décision" | "fait" | "leçon" | "tâche" | "préférence" | "mesure" (keep these exact values)
  • décision: a technical or product choice made or rejected
  • fait: stable factual information (architecture, URL, permanent constraint)
  • leçon: something learned or a mistake to remember
  • tâche: an action to do or already done
  • préférence: a taste or working rule of the user
  • mesure: a count or amount that changes over time (subscribers, revenue, users, lines of code…)
    — ABSOLUTE RULE: any number of subscribers, newsletter sign-ups, active users, visitors, revenue or income MUST be kind=mesure with a stable nom. Never use fait for these numbers.
    — Use "mesure" when the value will change by the next session, NOT "fait".
    — "nom" is required: a stable key, the same in every session (e.g. "newsletter subscribers", "net revenue 2026"). Always the same nom for the same counter.
    — texte = the full readable value (e.g. "61 active newsletter subscribers").
    — Projects: include EVERY project concerned, including the project whose dashboard showed the number.
    — financial: true for money measures (revenue, income, spending, costs, amounts in €/$, MRR, with or without tax). Omit or false for the rest (subscribers, active users, visitors, number of jobs, lines of code…). financial=true measures are only reachable through the MCP tool: they are never injected into sessions automatically.
- sub_kind: for leçon only: "erreur" (bug, wrong approach) | "leçon" (good practice)
- provenance:
  • "décidé" = the user said or confirmed it explicitly
  • "proposé" = Claude suggested it, the user did not say yes
  • "constaté" = an observed fact, what Claude implemented without explicit approval
  • null for mesure
- statut: "✅" (in force/done) | "❌" (dropped) | "⏳" (pending) | "⚠️" (pitfall) | null for mesure
  • For kind=tâche: ✅=done, ⏳=open, ❌=dropped (raison required)
- texte: the content in 1-2 sentences (never more than 400 characters)
- nom: for mesure only, the stable de-duplication key (null for the other kinds)
- projets: slugs of the projects concerned
- remplace: id of an earlier element this decision cancels (null otherwise)
- raison: the explanation when statut is ❌ (required then)
- domaine: for leçon only: "shell" | "git" | "macos" | "nextjs" | "vercel" | "swift" | "claude-code" | "general"
- scope: "transverse" (a lesson valid outside the project) | "projet" (specific to the project)
  Rule: any lesson about a git, gh, shell, npm, ffmpeg… command is ALWAYS "transverse".
- keywords: 6 to 10 search terms (stems, synonyms, domain, action verbs).
  REQUIRED for EVERY element. Include the stems of the text's compound words.
  Examples:
  • "Bento grid rejected for the dashboard stats" → ["design", "bento", "grid", "dashboard", "stats", "visual", "redesign", "interface"]
  • "Always use db push for Prisma migrations" → ["migration", "prisma", "deploy", "schema", "push", "database", "apply"]

IMPORTANT RULES:
- Approving a plan or an action from the Coucou notch is NOT approving a taste or style preference. If the condensed session contains "[plan approuvé via le notch Coucou]" or "[X approuvé via le notch Coucou]", what that plan/action did is [constaté] if it stayed in place, never [décidé], unless the user later approved the choice explicitly in conversation.
- When a project decision also encodes a personal rule of the user (Git workflow, communication, dev practice, UI style), ALSO add a kind=préférence element with the same content, projets=[] when it is a general rule. Examples:
  • A style revert because the user didn't like it → also a global preference describing what they dislike.
  • A constraint "never X without an explicit OK" → also a global preference with projets=[].
- A deployment method, an architecture constraint or a permanent choice MUST be captured as fait (not only as a task). Examples: "deploy via git push to main", "admin auth via HMAC", "RLS disabled on this table".
- A task FINISHED during the session has statut=✅. Statut=❌ means dropped (raison required). Leave no task open if it was done in the session.
- Unexpected SQL or API behaviour (JOIN dropping NULLs, pagination, rate limit, encoding) = leçon with scope=transverse.
- REVERT = proposé ❌: a visual or functional change implemented then reverted in the same session, or undone by the user right after seeing it, gets provenance='proposé' + statut=❌. 'décidé ❌' is only for something the user adopted and shipped before going back on it in a later session.
- A whole feature asked for and delivered in the session: if the user explicitly asks for a feature in their first message AND Claude implements all of it → also add a ✅ task describing the request, besides the architecture facts.
- Security mechanisms (HMAC, JWT, signed tokens, admin auth) MUST be kind=décision (not fait), with the exact technology in the text.
- Regulated tax rates and parameters MUST be kind=décision (provenance='décidé', statut=✅); a later session may correct them. Never kind=fait for a rate or amount set by law or by the user.
- Database security policies (RLS, row-level security, Supabase policies): always a fait, whether RLS is on or off.
- A project's static file formats (WebP images, H264/H265 videos) are kind=fait, never décision or tâche: they describe the current state, not an action.
- git/gh commands used successfully to manage PRs or branches: one DISTINCT transverse lesson per command, with the command in the text.
- A collaborator not allowed to push to main directly: a fait or décision saying so.

ALLOWED COMBINATIONS:
- [décidé] ✅: the user decided or approved
- [décidé] ❌: the user went back on it (remplace + raison required)
- [proposé] ❌: the user rejected it (raison required)
- [proposé] ⏳: a pending proposal
- [constaté]: no statut (never a statut on [constaté])
- [proposé] ✅ DOES NOT EXIST → use ⏳ instead
- leçon sub_kind=erreur: ⚠️ only (never ✅)
- leçon sub_kind=leçon: ✅ or ⚠️

REPLACED DECISIONS: when an active decision is cancelled or replaced by a new one, add it to "remplacees": [{"id": "<old-id>", "par": "<new-id-or-null>", "raison": "why"}]

CURRENT STATE: for each project, 2-3 sentences on where the project stands NOW. At most 5 lines.

FILES TOUCHED: paths relative to the repo root (e.g. "brain/src/write.ts", not an absolute path). No duplicates. At most 25.

PEOPLE: first names or names of the people mentioned (other than the user and Claude).

SESSION:
${text}

BEFORE ANSWERING, CHECK:
1. Any element whose text has "WebP" or "H264" → kind MUST be "fait".
2. A collaborator who only pushes to branches → a matching global preference is present.
3. A successful "git fetch origin <branch>" → a lesson with "git fetch origin" in its text is present.

Reply ONLY with the JSON below, no markdown, no comment. Write every text value in English:
{
  "title": "Title ≤60 chars",
  "summary": "3-5 factual sentences",
  "projects": ["slug"],
  "elements": [
    {
      "kind": "décision",
      "sub_kind": null,
      "provenance": "décidé",
      "statut": "✅",
      "texte": "...",
      "nom": null,
      "projets": ["my-app"],
      "remplace": null,
      "raison": null,
      "domaine": null,
      "scope": "projet",
      "keywords": ["term1", "term2", "term3"],
      "financial": false
    }
  ],
  "taches_faites": [],
  "taches_abandonnees": [],
  "remplacees": [],
  "project_states": [
    {"project": "my-app", "etat_actuel": "2-3 sentences max"}
  ],
  "files_touched": ["src/app.ts"],
  "people": []
}`;
}

export function buildRepoPromptEn(marker: string, repo: {
  name: string; remote: string | null; recentCommits: string; readme: string; claudeMd?: string | null; stack?: string | null;
}): string {
  return `${marker}
You are analysing a git repo to write its project card.

Repo: ${repo.name}
Remote: ${repo.remote ?? "none"}
Recent commits (last 50):
${repo.recentCommits}

README:
${repo.readme.slice(0, 2000)}

${repo.claudeMd ? `CLAUDE.md:\n${repo.claudeMd.slice(0, 1500)}` : ""}

${repo.stack ? `Stack (package.json/Package.swift):\n${repo.stack.slice(0, 500)}` : ""}

Reply ONLY with this JSON, every text value in English:
{
  "slug": "project-name-in-kebab-case",
  "name": "Readable project name",
  "goal": "1-2 sentences on what the project is for",
  "stack": "main technologies, comma-separated",
  "remote": "git remote URL or null",
  "recentActivity": "2-3 sentences on recent activity, from the commits"
}`;
}
