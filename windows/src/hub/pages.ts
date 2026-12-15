// The pages of the Coucou window drawn here, by id: Flow, Mail, Mochis, Memory and the
// plans (shell.ts draws the island's settings pages from settings/main.ts).

import type { FlowPageRenderer, PageId } from "./shell";
import { dictationPage } from "./pages/dictation";
import { notesPage } from "./pages/notes";
import { insightsPage } from "./pages/insights";
import { dictionaryPage, snippetsPage } from "./pages/words";
import { stylesPage } from "./pages/styles";
import { flowSettingsPage } from "./pages/flowsettings";
import { voicePage } from "./pages/voice";
import { roomPage } from "./pages/room";
import { mailBannedPage, mailOverviewPage, mailRulesPage, mailVIPPage } from "./pages/mail";
import { memoryRecurrencesPage, memorySearchPage, memorySettingsPage, memoryUsagePage } from "./pages/memory";
import { mochisCloudPage, mochisResultsPage, mochisTeamPage } from "./pages/mochis";
import { plansPage } from "./pages/plans";
import { memoryGraphPage } from "./pages/galaxy";
import { clipsPage } from "./pages/clips";

export const FLOW_PAGE_RENDERERS: Partial<Record<PageId, FlowPageRenderer>> = {
  dictation: dictationPage,
  notes: notesPage,
  insights: insightsPage,
  dictionary: dictionaryPage,
  snippets: snippetsPage,
  styles: stylesPage,
  flowsettings: flowSettingsPage,
  voice: voicePage,
  room: roomPage,
  mailOverview: mailOverviewPage,
  mailRules: mailRulesPage,
  mailBanned: mailBannedPage,
  mailVIP: mailVIPPage,
  mochisTeam: mochisTeamPage,
  mochisResults: mochisResultsPage,
  mochisCloud: mochisCloudPage,
  memorySearch: memorySearchPage,
  memoryGraph: memoryGraphPage,
  memoryRecurrences: memoryRecurrencesPage,
  clips: clipsPage,
  memoryUsage: memoryUsagePage,
  memorySettings: memorySettingsPage,
  plans: plansPage,
};
