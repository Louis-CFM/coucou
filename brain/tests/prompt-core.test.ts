import { describe, it, expect } from "vitest";
import { buildRepoPrompt, guessLanguage } from "../src/prompt-core.js";

describe("the language of what is posted", () => {
  it("is read from the PR's title and description, never its files", () => {
    expect(guessLanguage("fix(android): clarify usage-limit renewal in pt-BR\n\nThe pt-BR strings said the app restarts when the limit resets. This changes them to say it renews.")).toBe("en");
    expect(guessLanguage("Corrige le bug du notch quand la session est longue et que le Mac se met en veille pour la nuit")).toBe("fr");
    expect(guessLanguage("Corrige o texto da renovação do limite para que não pareça que o app vai reiniciar quando o uso acaba")).toBe("pt");
    expect(guessLanguage("fix: typo")).toBeNull();
    // code and links don't count
    expect(guessLanguage("```\nle la les et est des une pour dans que\n```\nUpdate the deploy steps so that they run in the order the Worker needs.")).toBe("en");
  });

  it("is said last in the prompt, even when everything else is in French", () => {
    const p = buildRepoPrompt({
      instructions: "Relis la pull request ci-dessous.", memory: "- rien", language: "fr",
      item: { type: "pr", number: 1198, title: "cloud: deploy notes from the first real deploy", body: "Deploy notes from the first real deploy of Coucou Cloud. The key now lives under Credentials, and the webhook secret is made once." },
    });
    expect(p.trim().split("\n\n").at(-1)).toMatch(/s'écrit en anglais/);
    expect(buildRepoPrompt({ instructions: "x", memory: "-", item: { type: "none", title: "Brief" } })).not.toContain("Langue de ce qui sera publié");
  });
});
