// "Talk it out" against the REAL cloud model: the scene with its goal, and the verdict on what a learner said.
// Skipped unless LIVE=1.   LIVE=1 npx vitest run test/live-talk.test.ts
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildJudgePrompt, buildScenePrompt, judgeSchema, sceneSchema, validateScene, validateVerdict, type Scene, type TalkCard } from "@/ai/conversation";
import { menuFor, SEEDS } from "@/lib/scenarios";
import { outcomeOf, type Line } from "@/lib/talk";

const env = Object.fromEntries(
  ["../../.env.local", "../../.env.development.local"].flatMap((f) => {
    const p = path.resolve(import.meta.dirname, f);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").map((l) => l.trim()).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]) : [];
  })
) as Record<string, string>;

const live = process.env.LIVE === "1";
const MODEL = "gemini-3.5-flash-lite";
const asJson = (schema: unknown) => (schema as { toJSON(): unknown }).toJSON();

async function appCheckToken() {
  const r = await fetch(`https://firebaseappcheck.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/apps/${env.VITE_FIREBASE_APP_ID}:exchangeDebugToken?key=${env.VITE_FIREBASE_API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ debug_token: env.VITE_APPCHECK_DEBUG_TOKEN }),
  });
  const j = (await r.json()) as { token?: string; error?: { message?: string } };
  if (!j.token) throw new Error(`App Check debug token exchange failed (HTTP ${r.status}): ${j.error?.message ?? "no token returned"}`);
  return j.token;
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
    it(`the scene for "${card.selectedText}" states the learner's facts without giving the expression away`, async () => {
      const token = await appCheckToken();
      const menu = menuFor(card.category, [], []);
      const raw = await generate(buildScenePrompt(card, menu), asJson(sceneSchema(menu)), token);
      let scene; try { scene = validateScene(raw, card, menu); } catch { scene = validateScene(raw, card, menu, { lenient: true }); } // as the app does after its retry
      console.log(`\n${card.selectedText}: [${scene.seedKey}] (${SEEDS.find((x) => x.key === scene.seedKey)?.tone})\n  situation: ${scene.situation}\n  opening:   ${scene.partnerName}: ${scene.openingLine}`);
      expect(scene.situation.length).toBeGreaterThan(30);
      expect(scene.situation.toLowerCase()).not.toContain(card.selectedText.toLowerCase()); // the situation never quotes the expression itself
    }, 60_000);
  }

  // The scene the learner is in, the expression, and what they say: what the real model makes of it.
  const judgeIt = async (scene: Scene, card: TalkCard, lines: Line[]) => {
    const token = await appCheckToken();
    const raw = await generate(buildJudgePrompt(scene, card, lines), asJson(judgeSchema({ forCloud: true })), token);
    const v = validateVerdict(raw);
    const said = lines.filter((l) => l.who === "learner").map((l) => l.text).join(" / ");
    console.log(`\n"${said}"\n  reading: ${v.reading}\n  result: ${v.result}\n  ${v.feedback}`);
    expect(v.feedback + v.reading).not.toMatch(/\bHindi\b/i); // it must not guess which other language was spoken
    return { v, outcome: outcomeOf(lines, card.selectedText, card.selectionKind, v) };
  };

  describe("the verdict on 'Something tells me'", () => {
    const card = cards[0]!;
    const scene: Scene = {
      situation: "You are at a restaurant with a friend. Your friend is sure the kitchen will get your order right, but you have a bad feeling about it and no proof.",
      partnerName: "Sam", partnerRole: "your friend", openingLine: "Relax, they never get it wrong here. Don't you think it will be fine?",
      seedKey: "restaurant", setting: "x",
    };
    const t = (said: string, want: string) => it(`${want}: "${said}"`, async () => { expect((await judgeIt(scene, card, L(said))).outcome).toBe(want); }, 60_000);
    t("Something tells me they will get it wrong.", "used");
    t("Something told me this would happen again.", "used");                       // another tense
    t("Something is telling me they will get it wrong.", "used");                  // another aspect
    t("I have a feeling they will get it wrong, but I can't prove it.", "similar"); // the same idea in other words
    t("Something tells me I went to the store yesterday.", "missed");              // the words, used wrongly
    t("I would like the soup, please.", "missed");
    t("Something tells me that they will get it wrong. Mera dil kehta hai ke yeh ghalat hoga.", "used"); // English with a little Urdu: still English where it counts
  });

  describe("the verdict on 'outside your wheelhouse'", () => {
    const card: TalkCard = { selectedText: "outside your wheelhouse", selectionKind: "phrase", category: "idiom", meaningEn: "beyond the area you know well or are skilled in" };
    const cannot: Scene = {
      situation: "You are in a job interview for a data engineering role. The recruiter asks if you can run their large SQL databases and big data workloads. You have never done that kind of work.",
      partnerName: "Priya", partnerRole: "the recruiter", openingLine: "We need someone to run our SQL databases and big data analytics. Is that something you can handle?",
      seedKey: "job-interview", setting: "x",
    };
    const can: Scene = { ...cannot, situation: "You are in a job interview for a data engineering role. The recruiter asks if you can run their large SQL databases and big data workloads. You have done exactly that for five years." };
    const t = (scene: Scene, said: string, want: string) => it(`${want}: "${said}"`, async () => { expect((await judgeIt(scene, card, L(said))).outcome).toBe(want); }, 60_000);
    t(cannot, "Honestly, that is outside of my wheelhouse.", "used");
    t(cannot, "I think big data is way outside my wheelhouse.", "used");            // an inserted word
    t(cannot, "That would be a bit outside of my wheelhouse, I'm afraid.", "used");
    t(can, "Yeah, I can do this. It is not something that is outside of my wheelhouse.", "used");   // negation: the learner's own case
    t(can, "Yes. Nothing here is outside my wheelhouse.", "used");
    t(cannot, "Is it a problem that this is outside my wheelhouse?", "used");       // a question
    t(cannot, "That is really not my area of expertise, I'm afraid.", "similar");   // the same idea in other words
    t(cannot, "I live outside the city, near a wheelhouse.", "missed");             // the words far apart: not the expression at all
    t(cannot, "I painted the fence outside your wheelhouse last week.", "missed");  // the words together, used in a literal sense
    t(cannot, "outside your wheelhouse mera dost bohat acha hai", "missed");        // words in another language's sentence
  });

  describe("the verdict on a single word ('reluctant')", () => {
    const card = cards[2]!;
    const scene: Scene = {
      situation: "You are at a community garden volunteer day. The coordinator asks you to lead the new composting group. You have never led anyone and you really do not want to do it.",
      partnerName: "Sarah", partnerRole: "the coordinator", openingLine: "Would you be willing to take charge of the composting group today?",
      seedKey: "volunteering", setting: "x",
    };
    const t = (said: string, want: string) => it(`${want}: "${said}"`, async () => { expect((await judgeIt(scene, card, L(said))).outcome).toBe(want); }, 60_000);
    t("I'm reluctant to lead the group, I have never done it.", "used");
    t("I was reluctant at first, but maybe.", "used");                              // another tense
    t("I'm hesitant to lead the group, I have never done it.", "similar");          // a synonym
    t("I would rather not lead anyone today.", "similar");                          // a paraphrase
    t("Sure, I love leading groups.", "missed");
  });
});
