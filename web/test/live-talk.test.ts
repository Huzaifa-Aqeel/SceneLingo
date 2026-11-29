// "Talk it out" against the REAL cloud model: the scene with its goal, and the verdict on what a learner said.
// Skipped unless LIVE=1.   LIVE=1 npx vitest run test/live-talk.test.ts
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildJudgePrompt, buildScenePrompt, judgeSchema, sceneSchema, validateScene, validateVerdict, type Scene, type TalkCard } from "@/ai/conversation";
import { menuFor, SEEDS } from "@/lib/scenarios";
import { outcomeOf, type Line } from "@/lib/talk";
import { usesTerm } from "@/lib/usesTerm";

const env = Object.fromEntries(
  ["../../.env.local", "../../.env.development.local"].flatMap((f) => {
    const p = path.resolve(import.meta.dirname, f);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]) : [];
  })
) as Record<string, string>;

const live = process.env.LIVE === "1";
const MODEL = "gemini-3.5-flash-lite";
const asJson = (schema: unknown) => (schema as { toJSON(): unknown }).toJSON();

async function appCheckToken() {
  const r = await fetch(`https://firebaseappcheck.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/apps/${env.VITE_FIREBASE_APP_ID}:exchangeDebugToken?key=${env.VITE_FIREBASE_API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ debug_token: env.VITE_APPCHECK_DEBUG_TOKEN }),
  });
  return ((await r.json()) as { token: string }).token;
}
async function generate(prompt: string, schema: unknown, token: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://firebasevertexai.googleapis.com/v1beta/projects/${env.VITE_FIREBASE_PROJECT_ID}/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.VITE_FIREBASE_API_KEY!, "X-Firebase-AppCheck": token },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", responseSchema: schema } }),
    });
    const j = (await r.json()) as { candidates?: { content: { parts: { text: string }[] } }[]; error?: { message: string } };
    if (j.candidates) return j.candidates[0]!.content.parts[0]!.text;
    if (r.status !== 500 && r.status !== 429 && r.status !== 503) throw new Error(`HTTP ${r.status}: ${j.error?.message}`);
    await new Promise((res) => setTimeout(res, 3000 * (attempt + 1)));
  }
  throw new Error("the model stayed busy");
}

const L = (...said: string[]): Line[] => said.flatMap((t) => [{ who: "partner" as const, text: "Go on." }, { who: "learner" as const, text: t }]);

describe.skipIf(!live)("Talk it out, real cloud model", () => {
  const cards: TalkCard[] = [
    { selectedText: "Something tells me", selectionKind: "phrase", category: "expression", meaningEn: "used to say you have a feeling or hunch about something" },
    { selectedText: "break the ice", selectionKind: "phrase", category: "idiom", meaningEn: "to start a conversation in a social setting" },
    { selectedText: "reluctant", selectionKind: "word", category: "vocabulary", meaningEn: "not wanting to do something" },
    { selectedText: "no cap", selectionKind: "phrase", category: "slang", meaningEn: "used to say you are being honest" },
  ];

  for (const card of cards) {
    it(`the scene for "${card.selectedText}" has a goal that does not give the expression away`, async () => {
      const token = await appCheckToken();
      const menu = menuFor(card.category, [], []);
      const raw = await generate(buildScenePrompt(card, menu), asJson(sceneSchema(menu)), token);
      const scene = validateScene(raw, card, menu);
      console.log(`\n${card.selectedText}: [${scene.seedKey}] (${SEEDS.find((x) => x.key === scene.seedKey)?.tone})\n  situation: ${scene.situation}\n  goal:      ${scene.goal}\n  opening:   ${scene.partnerName}: ${scene.openingLine}`);
      expect(scene.goal.length).toBeGreaterThan(10);
      expect(usesTerm(scene.goal, card.selectedText, card.selectionKind)).toBe(false);
    }, 60_000);
  }

  describe("the verdict on 'Something tells me'", () => {
    const card = cards[0]!;
    const scene: Scene = {
      situation: "You are at a restaurant with a friend. Your friend is sure the kitchen will get your order right, but you have a bad feeling.",
      goal: "Tell your friend you have a hunch the order will go wrong, even though you have no proof.",
      partnerName: "Sam", partnerRole: "your friend", openingLine: "Relax, they never get it wrong here. Don't you think it will be fine?",
      seedKey: "restaurant", setting: "x",
    };
    const verdictFor = async (lines: Line[]) => {
      const token = await appCheckToken();
      const raw = await generate(buildJudgePrompt(scene, card, lines), asJson(judgeSchema()), token);
      const v = validateVerdict(raw, lines);
      console.log(`\n"${lines.filter((l) => l.who === "learner").map((l) => l.text).join(" / ")}"\n  use=${v.expressionUse} (${v.usedWords ?? "-"})  meaning=${v.meaningConveyed} (${v.meaningWords ?? "-"})\n  ${v.feedback}`);
      return { v, outcome: outcomeOf(lines, card.selectedText, card.selectionKind, v) };
    };

    it("full credit for the expression used rightly", async () => {
      expect((await verdictFor(L("Something tells me they will get it wrong."))).outcome).toBe("used");
    }, 60_000);
    it("full credit for another tense", async () => {
      expect((await verdictFor(L("Something told me this would happen again."))).outcome).toBe("used");
    }, 60_000);
    it("partial credit for the same idea in other words", async () => {
      expect((await verdictFor(L("I have a feeling they will get it wrong, but I can't prove it."))).outcome).toBe("idea");
    }, 60_000);
    it("a wrong use of the expression is not full credit", async () => {
      expect((await verdictFor(L("Something tells me I went to the store yesterday."))).outcome).toBe("misused");
    }, 60_000);
    it("no credit for something unrelated", async () => {
      expect((await verdictFor(L("I would like the soup, please."))).outcome).toBe("missed");
    }, 60_000);
  });
});
