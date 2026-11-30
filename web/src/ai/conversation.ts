// "Talk it out": a short spoken scene in which the learner has a reason to use a saved expression.
// Three model tasks, all hybrid (the device first, the cloud as fallback):
//   makeScene   one structured request: a situation, a partner, and the partner's first line
//   replyStream the partner's answers, streamed so they can be spoken sentence by sentence
//   judge       one structured request at the end: how well the learner did
// What the learner said is never judged by the model alone: whether the words were used is checked in code.
import { getGenerativeModel, InferenceMode, Schema } from "firebase/ai";
import type { FirebaseApp } from "firebase/app";
import { z } from "zod";
import { usesTerm } from "@/lib/usesTerm";
import { transcript, type Judgement, type Line } from "@/lib/talk";
import type { Seed } from "@/lib/scenarios";
import { getAi, getCloudModel } from "./client";
import { askHybrid, streamHybrid } from "./hybrid";

export const CONVERSATION_PROMPT_VERSION = "1.2";

// All the model is told about the expression: the words, what kind of expression it is, and what it means.
export interface TalkCard {
  selectedText: string;
  selectionKind: string;
  category: string;
  meaningEn: string;
}

// ---------------------------------------------------------------- shared configuration
const onDevice = (schema?: unknown) => ({
  createOptions: {
    expectedInputs: [{ type: "text" as const, languages: ["en"] }],
    expectedOutputs: [{ type: "text" as const, languages: ["en"] }],
  },
  ...(schema ? { promptOptions: { responseConstraint: schema } } : {}),
});

// `schema` constrains the on-device model. `cloudSchema` is what the cloud model gets: the same shape, and it may carry
// hints only Gemini understands (such as propertyOrdering), which the on-device model is not sent.
export function structuredConfig(schema: ReturnType<typeof Schema.object>, cloudSchema: ReturnType<typeof Schema.object> = schema, cloudModel = getCloudModel()) {
  return {
    mode: InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: onDevice(schema),
    inCloudParams: { model: cloudModel, generationConfig: { responseMimeType: "application/json", responseSchema: cloudSchema } },
  };
}

export function chatConfig(cloudModel = getCloudModel()) {
  return {
    mode: InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: onDevice(),
    inCloudParams: { model: cloudModel, generationConfig: { temperature: 0.9, maxOutputTokens: 200 } },
  };
}

const cloudOnly = (app: FirebaseApp, inCloudParams: { model: string }) =>
  () => getGenerativeModel(getAi(app), { mode: InferenceMode.ONLY_IN_CLOUD, inCloudParams } as never);

const target = (c: TalkCard) => c.selectedText.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");

// ---------------------------------------------------------------- the scene
// The order the model writes the scene in: the moment first, so the choice of setting follows from it.
export const SCENE_ORDER = ["moment", "settingKey", "situation", "partnerName", "partnerRole", "openingLine"] as const;

// `forCloud` adds propertyOrdering, a hint that only Gemini understands. The on-device model gets the plain schema
// (its properties are listed in the same order, which it usually follows).
export const sceneSchema = (menu: readonly Seed[], opts: { forCloud?: boolean } = {}) =>
  Schema.object({
    properties: {
      moment: Schema.string(),
      settingKey: Schema.enumString({ enum: menu.map((s) => s.key) }),
      situation: Schema.string(),
      partnerName: Schema.string(),
      partnerRole: Schema.string(),
      openingLine: Schema.string(),
    },
    ...(opts.forCloud ? { propertyOrdering: [...SCENE_ORDER] } : {}),
  });

const sceneOutput = z.object({
  moment: z.string().trim().max(160).default(""),
  settingKey: z.string().default(""),
  situation: z.string().trim().min(10).max(500),
  partnerName: z.string().trim().min(1).max(30),
  partnerRole: z.string().trim().min(3).max(60),
  openingLine: z.string().trim().min(3).max(240),
});
export type Scene = Omit<z.infer<typeof sceneOutput>, "settingKey" | "moment"> & { seedKey: string; setting: string };

// What a scene should be like for each kind of expression.
const SCENE_NOTE: Record<string, string> = {
  vocabulary: "The word should come up where it is the natural choice.",
  idiom: "The idiom should come up where its figurative meaning fits, not a literal one.",
  slang: "Keep the conversation casual, between people who are relaxed with each other.",
  expression: "The expression should come up where it does its usual job in a conversation.",
};

// The request carries the expression, its meaning, its type and the menu, and nothing else: no saved line,
// no video title. Which setting fits is the model's choice; which settings are on offer is the app's.
export function buildScenePrompt(card: TalkCard, menu: readonly Seed[]): string {
  const t = target(card);
  return [
    `You write short, realistic scenes for people learning English to practise speaking out loud.`,
    `The learner is practising this expression: "${t}" (type: ${card.category}; meaning: ${card.meaningEn}).`,
    SCENE_NOTE[card.category] ?? "",
    ``,
    `How to choose the setting:`,
    `1. First work out the moment this expression is for: what a speaker is doing when they say it, in a few words (for example "asking for a favour gently" or "admitting you made a mistake").`,
    `2. Then pick the ONE setting below that passes both checks:`,
    `   - The moment fits: in that setting, the learner would have a real reason to do exactly that, without being pushed into it. A setting where they would only answer a factual question does not fit.`,
    `   - A native speaker would really say it there, in the tone of that setting. Each setting is marked casual, neutral or formal: match the tone of the expression itself, so a casual expression does not go in a formal setting.`,
    ...menu.map((s) => `- ${s.key} (${s.tone}): ${s.setting}`),
    ``,
    `Write a scene in that setting that gives the learner a concrete reason to do that moment, but where a good answer is not forced. Put the learner in the position the moment belongs to, not the opposite one: if the moment is admitting something is beyond your skills, the learner is the one who lacks the skill here; if it is voicing a hunch, they have a feeling and no proof. Never put the expression, or a near copy of it, in the scene.`,
    ``,
    `Return:`,
    `- moment: what the expression is for, as worked out in step 1.`,
    `- settingKey: the key of the setting you chose.`,
    `- situation: two or three short sentences (about 60 words at most) in the second person ("You are ..."), plain English. Say where the learner is and what is happening, and state every fact about the learner that decides what they should say, so the learner can tell what to say from the situation alone and never has to guess. Example: if the expression is about something being beyond your skills, say outright that you have never done this kind of work; if it is about having a hunch, say that you have a feeling and no proof. Never leave open whether the learner can or cannot, knows or does not know, agrees or disagrees.`,
    `- partnerName: a common first name.`,
    `- partnerRole: who the partner is to the learner, in a few words (for example "your manager").`,
    `- openingLine: what the partner says first, at most 25 words, natural spoken English, ending in a way the learner can answer.`,
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
}

export function validateScene(raw: unknown, card: TalkCard, menu: readonly Seed[], opts: { lenient?: boolean } = {}): Scene {
  let obj: unknown = raw;
  if (typeof raw === "string") { try { obj = JSON.parse(raw); } catch { throw new Error("invalid_format"); } }
  const r = sceneOutput.safeParse(obj);
  if (!r.success) throw new Error("invalid_scene");
  const t = target(card);
  // The scene must not hand the answer over.
  if (!opts.lenient && [r.data.openingLine, r.data.situation].some((s) => s && usesTerm(s, t, card.selectionKind))) throw new Error("scene_gives_the_answer_away");
  const seed = menu.find((s) => s.key === r.data.settingKey) ?? menu[0]!; // a key that is not on the menu falls back to the first
  const { settingKey: _k, moment: _m, ...scene } = r.data; // the moment only guides the choice, it is not kept
  return { ...scene, seedKey: seed.key, setting: seed.setting };
}

export async function makeScene({ app, card, menu }: { app: FirebaseApp; card: TalkCard; menu: readonly Seed[] }): Promise<Scene> {
  const config = structuredConfig(sceneSchema(menu), sceneSchema(menu, { forCloud: true }));
  const prompt = buildScenePrompt(card, menu);
  const { value } = await askHybrid({
    hybrid: getGenerativeModel(getAi(app), config),
    cloud: cloudOnly(app, config.inCloudParams),
    prompt,
    retryPrompt: `${prompt}\nImportant: neither the situation nor the opening line may contain "${target(card)}" or a form of it.`,
    parse: (t) => validateScene(t, card, menu),
    lenient: (t) => validateScene(t, card, menu, { lenient: true }),
  });
  return value;
}

// ---------------------------------------------------------------- the partner's replies
export function buildReplyPrompt(scene: Scene, card: TalkCard, lines: readonly Line[], last: boolean): string {
  return [
    `You are ${scene.partnerName}, ${scene.partnerRole}. Situation: ${scene.situation}`,
    `You are talking out loud with someone who is learning English.`,
    `Rules: stay in the role. Reply in one or two short, natural sentences, in plain everyday English, as people speak. Never mention being an AI, a lesson, or any phrase to practise. Do not correct their English. React to what they just said. Never use the words "${target(card)}" yourself.`,
    last ? `This is the last thing you say: close the conversation naturally and warmly in one short sentence, with no question.` : `Keep the conversation going with a comment or a short question.`,
    ``,
    `The conversation so far:`,
    transcript(lines, scene.partnerName),
    ``,
    `Write only what ${scene.partnerName} says next.`,
  ].join("\n");
}

export async function replyStream({ app, scene, card, lines, last, onText, isCancelled }: { app: FirebaseApp; scene: Scene; card: TalkCard; lines: readonly Line[]; last: boolean; onText: (chunk: string) => void; isCancelled?: () => boolean }): Promise<string> {
  const config = chatConfig();
  const { text } = await streamHybrid({
    hybrid: getGenerativeModel(getAi(app), config),
    cloud: cloudOnly(app, config.inCloudParams),
    prompt: buildReplyPrompt(scene, card, lines, last),
    onText,
    isCancelled,
  });
  return text.trim();
}

// ---------------------------------------------------------------- the verdict
// The order the model writes the verdict in: it first restates what the learner meant, then decides.
export const JUDGE_ORDER = ["reading", "result", "feedback", "betterVersion"] as const;

// `forCloud` adds propertyOrdering, a hint that only Gemini understands; the on-device model gets the plain schema.
export const judgeSchema = (opts: { forCloud?: boolean } = {}) =>
  Schema.object({
    properties: {
      reading: Schema.string(),
      result: Schema.enumString({ enum: ["used", "similar", "not_used"] }),
      feedback: Schema.string(),
      betterVersion: Schema.string(),
    },
    ...(opts.forCloud ? { propertyOrdering: [...JUDGE_ORDER] } : {}),
  });

const judgeOutput = z.object({
  reading: z.string().trim().max(300).default(""),
  result: z.enum(["used", "similar", "not_used"]),
  feedback: z.string().trim().min(1).max(400),
  betterVersion: z.string().trim().max(240).default(""),
});
export type Verdict = Judgement & { reading: string; feedback: string; betterVersion: string };

// What a good use looks like for each type of expression, and what counts as saying it another way.
const USE_NOTE: Record<string, string> = {
  vocabulary: "It is a word: it must be the right word for this moment, with its intended meaning. A synonym or a close paraphrase of the word counts as similar.",
  idiom: "It is an idiom: it must be used with its figurative meaning, not a literal one. The same idea in the learner's own words counts as similar.",
  expression: "It is an expression: it must do the job this expression is for. The same idea in the learner's own words counts as similar.",
  slang: "It is slang: the meaning must be right and the tone must suit the situation. The same idea in the learner's own words counts as similar.",
};
const KIND_NOTE: Record<string, string> = {
  phrase: " The phrase must be used as a whole, not just some of its words.",
  word: " Another tense or number of the word is fine.",
};

export function buildJudgePrompt(scene: Scene, card: TalkCard, lines: readonly Line[]): string {
  const t = target(card);
  return [
    `You check an English speaking practice answer. Be honest and plain: say what was right or wrong, and do not praise what was not good. The text below was typed by speech recognition, so tiny mishearings are possible.`,
    `Expression: "${t}" (type: ${card.category}; meaning: ${card.meaningEn}).`,
    `${USE_NOTE[card.category] ?? ""}${KIND_NOTE[card.selectionKind] ?? ""}`.trim(),
    `Situation: ${scene.situation} The partner was ${scene.partnerName}, ${scene.partnerRole}.`,
    ``,
    transcript(lines, scene.partnerName),
    ``,
    `Read the learner's whole answer and decide how it relates to the expression:`,
    `- "used": they used the expression, in a normal form (another tense or verb form such as "told" or "is telling", another number, a different pronoun, negation, a question), with its meaning applied rightly, in an English sentence that makes sense as an answer to the partner in this situation.`,
    `- "similar": they did not use the expression, but they expressed the same meaning in other words, in English.`,
    `- "not_used": anything else. The expression is missing, or it is used with the wrong meaning, or the answer is not English or makes no sense. If their lines are mostly another language, a mix of languages, or nonsense words (speech recognition may produce nonsense when someone speaks another language), it is not_used even if the expression's words appear. Never name the other language: in writing you cannot tell, for example, Urdu from Hindi, so just say "another language".`,
    `Do not mark an answer wrong only because it does not look like the dictionary form.`,
    `One exception: a few expressions only work in one polarity (such as "not bat an eye" or "not lift a finger"). Using those the wrong way round is not_used.`,
    ``,
    `Return:`,
    `- reading: one plain sentence saying what the learner meant, with any negation or question resolved. Example: "It is not impossible" means "It is possible".`,
    `- result: used, similar or not_used.`,
    `- feedback: one or two plain sentences. Say first what happened (they used it correctly, they said it another way, or they did not use it), then the one thing that matters most. No filler praise. You can only read their words, so do not comment on voice, tone or pronunciation.`,
    `- betterVersion: one natural sentence they could have said in this situation using the expression "${t}".`,
  ].filter(Boolean).join("\n");
}

export function validateVerdict(raw: unknown): Verdict {
  let obj: unknown = raw;
  if (typeof raw === "string") { try { obj = JSON.parse(raw); } catch { throw new Error("invalid_format"); } }
  const r = judgeOutput.safeParse(obj);
  if (!r.success) throw new Error("invalid_verdict");
  return r.data;
}

export async function judge({ app, scene, card, lines }: { app: FirebaseApp; scene: Scene; card: TalkCard; lines: readonly Line[] }): Promise<Verdict> {
  const config = structuredConfig(judgeSchema(), judgeSchema({ forCloud: true }));
  const { value } = await askHybrid({
    hybrid: getGenerativeModel(getAi(app), config),
    cloud: cloudOnly(app, config.inCloudParams),
    prompt: buildJudgePrompt(scene, card, lines),
    parse: (t) => validateVerdict(t),
  });
  return value;
}
