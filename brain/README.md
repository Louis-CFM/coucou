# coucou-brain

The memory of [Coucou](https://github.com/Louis-CFM/coucou), the Mac app that lives in your notch. It indexes your
Claude Code sessions and your Claude conversations into a memory on your Mac that you can search, that Claude
Code can read (hooks and an MCP server), and that your **Mochis**, small agents, work from: a morning brief, a
draft reply to a mail, a task you keep asking Claude to do. Nothing leaves your Mac; secrets are masked before
anything goes to the model, which is your own Claude Code.

```bash
npm install -g coucou-brain
brain index
```

Then open Coucou → **Memory** and **Mochis**. Needs Node 20 or later and [Claude Code](https://claude.com/claude-code).

Since 0.8, nine ready-made Mochis also work on your repositories (Night Shift, CI Fixer, PR Reviewer, Deps & Security,
Issue Triage, Ship Log, Prod Watch, Release Prep, Memory Gardener). Each works in its own git worktree, with no
network; what it made — a draft PR, a review, a reply — waits for your click in Coucou, then goes out with your own
`git` and `gh`:

```bash
brain mochi presets
brain mochi add pr-reviewer --repo ~/code/my-app
brain mochi enable pr-reviewer on
brain mochi list
```

Since 0.9, **Coucou Cloud** runs the ready-made Mochis while your Mac sleeps — all but the Memory Gardener, whose memory
stays on your Mac ($9 a month, on your own Anthropic key). Set it up in Coucou → Mochis → Cloud, or here:

```bash
brain cloud login
brain cloud key
brain cloud add pr-reviewer
brain cloud add night-shift
brain cloud status
```
Your settings live in `~/CoucouBrain/.state/config.json`, so an update keeps them. MIT license.

---

# Coucou Brain (en français)

Transforme les sessions Claude Code et les repos git locaux en un second cerveau structuré — pages Markdown reliées entre elles, éléments extraits par type (décisions, faits, leçons, tâches, préférences, mesures), couverture vérifiable.

## Ce que ça fait

1. **Collecte** les sessions Claude Code (`~/.claude/projects/`) et les repos git locaux
2. **Masque** les secrets avant tout envoi au modèle (clés API, tokens, JWT, IBAN, numéros de carte…)
3. **Digère** chaque session via `claude -p` pour en extraire un `SessionDigest` : titre, résumé, éléments typés (kind : décision / fait / leçon / tâche / préférence / mesure), tâches, fichiers touchés, personnes, état du projet
4. **Sessions longues** : découpées en morceaux (~100k tokens chacun), chaque morceau digéré séparément puis fusionné avec déduplication
5. **Maintient un état par projet** dans `~/CoucouBrain/.state/proj/` — chaque élément a un ID stable, les nouveaux ingests ajoutent sans écraser
6. **Reconstruit** les pages Markdown depuis l'état (sans LLM) : `rebuild`
7. **Commite** automatiquement dans le git local de `~/CoucouBrain/`

Les données restent en local — aucun remote, aucune télémétrie.

## Structure de ~/CoucouBrain/

```
~/CoucouBrain/
  records/        ← une fiche par session (AAAA-MM-JJ_projet_hash.md)
  projects/       ← une page par projet, reconstruite depuis l'état
  people/         ← une page par personne mentionnée
  lessons.md      ← leçons transverses (tous projets)
  INDEX.md        ← index court, première chose que Claude lira
  .gitignore      ← exclut .state/
  .state/         ← manifest SQLite + états par projet (non suivi par git)
    manifest.db          ← sessions et repos traités (hash, status, prompt_hash)
    proj/                ← JSON par page (éléments, project_states, files_touched)
```

## Installation

```bash
cd brain
npm install
npm run build
npm link   # rend `brain` disponible en ligne de commande
```

## Usage

```bash
# Voir ce qui serait traité (aucun appel LLM)
brain ingest --dry-run

# 3 sessions de test
brain ingest --limit 3

# Seulement le projet coucou
brain ingest --project coucou

# Seulement depuis une date
brain ingest --since 2026-10-01

# Re-digérer malgré le cache (prompt changé)
brain ingest --force

# Reconstruire les pages sans LLM
brain rebuild

# Stats (JSON)
brain stats --pretty

# Quels souvenirs les agents utilisent (hooks + MCP, compté en local dans .state/usage.jsonl)
brain usage

# Vérifier la couverture des éléments attendus
brain coverage

# Ajouter une correction manuelle (jamais écrasée par l'ingestion)
brain correct "texte de la correction"

# Remettre tout en pending pour re-ingestion complète
brain reset
```

## Coucou Cloud

Les Mochis qui relisent les nouvelles PR peuvent tourner dans Coucou Cloud
(`cloud/` à la racine du dépôt), Mac éteint, sur Claude Managed Agents, avec ta
propre clé API Anthropic.

```bash
# Essayer un Mochi une fois sur Managed Agents, sans le Cloud et sans rien poster
brain cloud try pr-reviewer --pr 1148

# Se connecter au Cloud avec GitHub (code à taper sur github.com)
brain cloud login --url https://coucou-cloud.<toi>.workers.dev --client-id <client id de l'app GitHub>

# Envoyer au Cloud la clé API rangée par « brain mochi key » (vérifiée, puis chiffrée)
brain cloud key

# Faire tourner un Mochi dans le Cloud : le Mac arrête de surveiller GitHub pour lui
brain cloud add pr-reviewer
brain cloud remove pr-reviewer

# Les runs du Cloud, et ce qui attend un clic
brain cloud runs
brain cloud post <runId>
brain cloud discard <runId>
```

Le jeton du Cloud est rangé dans le Trousseau (« Coucou Cloud »). Sur le disque,
il n'y a que l'adresse du Cloud et le client id, dans `.state/cloud/config.json`.

## Configuration

`brain.config.json` (commité, valeurs par défaut publiques) :

```json
{
  "brainPath": "~/CoucouBrain",
  "claudeProjectsPath": "~/.claude/projects",
  "repoPaths": ["~/Developer"],
  "additionalRepoPaths": ["~/Documents/Projets"],
  "mergeModel": "opus",
  "digestModel": "sonnet",
  "maxChunkTokens": 100000,
  "language": "fr",
  "repoAliases": {}
}
```

`brain.config.local.json` (gitignored, overrides personnels) :

```json
{
  "mergeModel": "sonnet"
}
```

`digestModel` est le modèle qui lit chaque session pour écrire sa fiche (`brain ingest`) : Sonnet par défaut, parce que c'est l'appel le plus fréquent. `mergeModel` sert aux brouillons de skills et de Mochis, plus rares. Quand Claude refuse pour une limite (quota atteint, rate limit, prompt trop long), `brain ingest` s'arrête là sans relancer et sans marquer les sessions en échec : elles repassent au prochain run.

## Ingestion en arrière-plan

Quand une app lance `brain ingest --background` à intervalle régulier (Coucou sur Windows et Linux, toutes les heures), chaque session lue dépense la limite Claude de l'utilisateur. Alors : rien ne tourne tant que `depth` est `search` (le défaut) ; en `live`, seules les sessions des 7 derniers jours sont lues ; en `live` comme en `full`, au plus `dailyLimit` sessions par jour (20 par défaut, `0` coupe tout) ; jamais deux ingests à la fois (`.state/ingest.lock`) ; arrêt après 3 échecs de suite ; les dépôts ne sont pas lus. L'avancement est dans `.state/ingest-progress.json` et `brain status --json` (`digest`, `digestedToday`) pour que l'app l'affiche et puisse l'arrêter. Un `brain ingest` tapé à la main reste le choix de l'utilisateur : sans limite, mais avec le verrou.

## Cache et re-ingestion

Le manifeste SQLite (`~/CoucouBrain/.state/manifest.db`) suit chaque session avec son `prompt_hash` — le SHA-256 du template de prompt au moment de la digestion. Une relance ne retraite que :
- les sessions nouvelles (pas encore dans le manifeste)
- les sessions modifiées (hash du fichier différent)
- les sessions en échec (status `failed`)
- les sessions dont le `prompt_hash` ne correspond plus au prompt actuel (si `--force`)

## PIÈGE : auto-ingestion

Les appels à `claude -p` créent eux-mêmes des sessions dans `~/.claude/projects/`. Ils tournent depuis `~/CoucouBrain/.state/digestion/`, dont le chemin Claude correspond à un dossier exclu de l'ingestion.

## Éléments et provenance

Chaque élément extrait a un `kind`, une `provenance` et un `statut` :

| kind | description |
|------|-------------|
| `décision` | Choix architectural, de workflow ou de style |
| `fait` | État actuel d'un projet (déploiement, format, config) |
| `leçon` | Erreur ou apprentissage réutilisable |
| `tâche` | Action demandée ou accomplie dans la session |
| `préférence` | Règle personnelle (workflow, style, communication) |
| `mesure` | Métrique nommée (MRR, abonnés…) |

Provenance : `décidé` (confirmé) · `proposé` (non validé) · `constaté` (fait observé, implémenté)

Statut : `✅` (en vigueur/faite) · `❌` (abandonné, raison obligatoire) · `⏳` (en attente) · `⚠️` (piège) · `null`

## Tests et couverture

```bash
npm test            # tests unitaires (vitest)
brain coverage      # compare les pages aux entrées du golden set
```

Le golden set (`tests/golden-set.json`) liste les éléments critiques attendus après ingestion, avec une priorité `must` (bloquant) ou `should` (objectif).
