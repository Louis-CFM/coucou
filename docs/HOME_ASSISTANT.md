# Coucou × Home Assistant : Mochi dans la maison

Plan de travail pour Claude Code. Mac (`NotchBuddy/`) d'abord ; Windows / Linux (`windows/`) et l'iPhone ne bougent pas
dans ce plan. Chaque phase = une PR, avec ses tests, et rien ne sort de ce qui est demandé dans la phase.

## L'idée

Coucou sait déjà tout de tes sessions d'agents : qui réfléchit, qui a fini, qui attend une autorisation.
Home Assistant pilote la maison et ses enceintes vocales (Home Assistant Voice Preview Edition, un anneau de LED + un haut-parleur).
On relie les deux :

- Claude Code a fini → l'enceinte du salon dit « Claude a fini » et son anneau passe au vert.
- Claude attend une autorisation → l'anneau devient orange et l'enceinte prévient (une fois, pas en boucle).
- Depuis le canapé : « dis à Claude de lancer les tests » → une carte de confirmation s'ouvre dans le notch ; un clic et c'est parti.

Coucou reste la source de vérité sur les agents. Home Assistant n'est qu'un écran et une voix de plus, comme l'iPhone.

## Règles non négociables

- **Désactivé par défaut.** Interrupteur dans Réglages → Intégrations → Home Assistant. Éteint = aucun appel réseau, 0 % CPU.
- **Le Mac joint Home Assistant, jamais l'inverse.** Aucun port ouvert sur le Mac, aucun serveur qui écoute le réseau
  (même principe que n8n et que `REMOTE.md`). Les événements partent en HTTP POST, les commandes arrivent par une
  connexion WebSocket **ouverte par le Mac**.
- **Réseau limité à l'instance configurée.** Une seule URL (http ou https, locale ou Tailscale), rien d'autre, pas de télémétrie.
- **Secrets dans le Trousseau.** Le jeton longue durée Home Assistant et l'ID du webhook (aléatoire, généré par Coucou)
  ne sont jamais écrits sur disque ni dans les logs.
- **Minimum de données qui sortent.** Un événement contient : le type, l'ID de pilule, le nom affiché de l'agent, le nom du
  dossier de la session (pas le chemin complet), l'heure. **Jamais** : le prompt, le code, les diffs, les commandes du
  terminal, le contenu des questions ou des autorisations. Un test le vérifie (voir phase 1).
- **Règles de CLAUDE.md inchangées.** Home Assistant ne peut **jamais** approuver une permission Claude Code / Codex, ni envoyer
  un e-mail. Toute consigne venue de Home Assistant passe par une carte de confirmation dans le notch : rien ne s'exécute sans
  le clic. Refuser une permission : seulement par la carte aussi dans ce plan (pas de refus « à distance » sans clic).
- **Ne jamais bloquer Claude Code.** L'envoi vers Home Assistant est asynchrone, hors du chemin du hook ; si Home Assistant ne
  répond pas, l'événement est abandonné (timeout 3 s, pas de file infinie).
- **Ne pas restyler l'existant.** La pilule et les réglages suivent le style actuel des intégrations (Resend, n8n…).
- **Pill ID stable :** `integration_homeassistant`. Ne jamais le renommer ensuite.

## Ce que fait chaque côté

| Côté | Rôle |
|---|---|
| **Coucou (Mac)** | Publie les changements d'état des sessions vers un webhook Home Assistant. Reçoit des commandes par WebSocket, les montre en carte de confirmation. Affiche une pilule « Home Assistant » (connecté / erreur). |
| **Home Assistant** | Reçoit les événements (déclencheur `webhook`), met à jour des entités « Coucou », pilote l'anneau LED et les annonces de l'enceinte, envoie des commandes (événement `coucou_command`). Fourni sous forme de blueprint + paquet YAML dans `homeassistant/`. |

## Architecture (Mac)

Nouveau dossier `NotchBuddy/Sources/App/HomeAssistant/` :

| Fichier | Rôle |
|---|---|
| `HASettings.swift` | Interrupteur, URL de l'instance, jeton (Trousseau), ID de webhook (Trousseau, généré une fois, bouton « régénérer »), cases « envoyer les événements » / « accepter les commandes », choix des pilules suivies (toutes par défaut). |
| `HAEvent.swift` | Le seul contrat sortant : `struct HAEvent: Encodable` (`event`, `pill_id`, `agent`, `project`, `at`). Énumération fermée des types (voir tableau). Aucun champ libre. |
| `HAPublisher.swift` | Abonné à `AppState` (pas au hook directement) : transforme les transitions de pilule en `HAEvent`, regroupe (`working` n'est envoyé qu'au début d'un tour, pas à chaque outil), envoie en `POST {url}/api/webhook/{id}` avec `URLSession` éphémère, timeout 3 s, sans relance. |
| `HACommandClient.swift` | WebSocket vers `{url}/api/websocket` : `auth` avec le jeton, `subscribe_events` sur `coucou_command`, reconnexion avec attente croissante (5 s → 5 min). Ne garde aucune commande en mémoire plus de 2 min. |
| `HACommand.swift` | Le seul contrat entrant : énumération fermée (voir tableau), décodage strict, toute commande inconnue ignorée et loguée en une ligne. |
| `HACommandCards.swift` | Carte de confirmation dans l'île pour les commandes qui agissent (« Home Assistant demande : *lancer les tests* → Claude · coucou »), boutons Envoyer / Annuler. |
| `HAPill.swift` | La pilule : état de la connexion (connecté, erreur d'authentification, injoignable), dernier événement envoyé, lien « Ouvrir Home Assistant ». |

Chaîne sortante : hook → `HookServer` → `AppState` → `HAPublisher` → webhook.
Chaîne entrante : Home Assistant → `HACommandClient` → `HACommand` → carte (si besoin) → `InstructionRunner` / focus de pilule.

### Événements sortants

| `event` | Quand | Usage côté maison (exemple) |
|---|---|---|
| `session_started` | `SessionStart` | — |
| `thinking` | `UserPromptSubmit` | Anneau bleu qui respire |
| `working` | premier `PreToolUse` d'un tour | Anneau bleu |
| `waiting_permission` | `PermissionRequest` | Anneau orange + « Claude attend ton autorisation » (une fois par demande) |
| `waiting_question` | `AskUserQuestion` | Anneau orange + « Claude a une question » |
| `finished` | `Stop` | Anneau vert 10 s + « Claude a fini » (si la session a duré plus de N minutes, réglable côté HA) |
| `error` | `StopFailure` | Anneau rouge + « Claude s'est arrêté sur une erreur » |
| `rate_limited` | notification de limite | « Limite de ton forfait atteinte » |
| `session_ended` | `SessionEnd` | Anneau éteint |

### Commandes entrantes (`coucou_command`)

| `command` | Paramètres | Effet | Confirmation |
|---|---|---|---|
| `status` | — | Coucou répond par un événement `status` (liste des pilules actives et leur état) | Non |
| `focus` | `pill_id` | Ouvre l'île sur cette pilule (comme un clic) | Non |
| `instruct` | `pill_id`, `text` (≤ 500 caractères) | Continue la session comme une consigne de l'iPhone (`InstructionRunner`) | **Toujours** (carte) |
| `mochi` | `emote` (liste fermée : `wave`, `happy`, `sleep`) | Petite réaction de Mochi dans le notch | Non |

`approve` n'existe pas et ne doit jamais exister. `instruct` est réservé au build GitHub (comme `InstructionRunner` : le build
App Store est sandboxé et ne peut pas lancer `claude`) ; dans le build App Store, la commande est ignorée et la carte l'explique.

## Côté Home Assistant (dossier `homeassistant/` du dépôt)

- `blueprints/coucou_voice_satellite.yaml` : blueprint d'automatisation. Entrées : l'ID du webhook, l'anneau LED (`light`),
  l'enceinte (`assist_satellite` ou `media_player`), durée minimale d'une session pour annoncer la fin, heures silencieuses.
- `packages/coucou.yaml` (optionnel) : un capteur « Coucou » par agent (état + dernier événement) alimenté par le webhook,
  et un script `coucou_instruct` qui émet l'événement `coucou_command`, exposable à l'assistant vocal
  (« dis à Claude de… »).
- `README.md` : installation en 5 étapes, en français et en anglais.

Le webhook est créé avec `local_only: true` par défaut ; pour un Mac hors de chez soi, passer par Tailscale plutôt que
d'ouvrir l'instance sur Internet (expliqué dans le README).

## Phases (une PR chacune)

**Phase 1 : publier les événements.** `HASettings` (URL, jeton, webhook, interrupteur), `HAEvent`, `HAPublisher`, la pilule
avec l'état de la connexion, bouton « Envoyer un test » dans les réglages.
Critères : rien ne part quand c'est éteint ; un hook ne prend pas une milliseconde de plus (envoi hors du chemin du hook) ;
Home Assistant éteint = pilule en erreur, aucun ralentissement.
Tests : encodage de `HAEvent` (aucun champ en dehors de la liste, et une table qui vérifie qu'un prompt, un chemin complet ou
un diff présents dans le payload du hook n'arrivent jamais dans l'événement) ; regroupement des `working` ; timeout.

**Phase 2 : le kit Home Assistant.** Dossier `homeassistant/` : blueprint, paquet, README. Testé sur un Voice PE réel
(anneau + annonces) et sur un `media_player` classique. Aucune ligne Swift dans cette PR.

**Phase 3 : recevoir des commandes.** `HACommandClient`, `HACommand`, commandes `status`, `focus`, `mochi`.
Tests : décodage strict (table de payloads valides / invalides / inconnus), reconnexion, rien n'est exécuté quand
« accepter les commandes » est décoché.

**Phase 4 : les consignes à la voix.** Commande `instruct` + `HACommandCards` + branchement sur `InstructionRunner`
(build GitHub). Script `coucou_instruct` côté Home Assistant, exemple de phrase pour l'assistant vocal.
Critères : sans clic, rien ne s'exécute ; une consigne de plus de 2 min est abandonnée ; la session visée doit être connue
de ce Mac (dossier et ID de session pris dans les hooks, jamais dans la commande, comme pour l'iPhone).

**Phase 5 : finitions.** Traductions (catalogue existant, 16 langues), `docs/SPEC.md`, section README, CHANGELOG, What's new,
puis release (règles de release de CLAUDE.md).

Pistes pour plus tard (hors de ce plan) : Mochi sur une tablette murale (une page web légère qui lit les entités
« Coucou » de Home Assistant, dans l'esprit de `design/prototype/notch-buddy.html`) ; même intégration dans `windows/`.

## Build App Store (sandbox)

À vérifier à chaque phase : `com.apple.security.network.client` suffit (connexions sortantes seulement, aucun serveur).
Une URL en `http://` sur le réseau local demande l'exception ATS `NSAllowsLocalNetworking` et l'accès au réseau local
(`NSLocalNetworkUsageDescription`) : à ajouter avec un texte clair. `instruct` reste dans le build GitHub, c'est écrit dans la PR.
