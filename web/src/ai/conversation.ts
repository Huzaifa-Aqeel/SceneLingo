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
import { saidIn, transcript, type Judgement, type Line } from "@/lib/talk";
import type { Seed } from "@/lib/scenarios";
import { getAi, getCloudModel } from "./client";
import { askHybrid, streamHybrid } from "./hybrid";

export const CONVERSATION_PROMPT_VERSION = "1.1";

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
export const SCENE_ORDER = ["moment", "settingKey", "situation", "goal", "partnerName", "partnerRole", "openingLine"] as const;

// `forCloud` adds propertyOrdering, a hint that only Gemini understands. The on-device model gets the plain schema
// (its properties are listed in the same order, which it usually follows).
export const sceneSchema = (menu: readonly Seed[], opts: { forCloud?: boolean } = {}) =>
  Schema.object({
    properties: {
      moment: Schema.string(),
      settingKey: Schema.enumString({ enum: menu.map((s) => s.key) }),
      situation: Schema.string(),
      goal: Schema.string(),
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
  goal: z.string().trim().max(240).default(""),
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
    `- goal: one sentence, written for this exact situation, saying what the learner needs to get across to the partner. It describes the same moment and the learner's position in it, the way you would explain it to a friend, and it may only use facts that are stated in your situation. It never uses the expression or a near copy of it. Example: "Tell the waiter politely that your order is wrong and ask for it to be fixed."`,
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
  // The first line must not hand the answer over, and neither may the goal.
  if (!opts.lenient && [r.data.openingLine, r.data.situation, r.data.goal].some((s) => s && usesTerm(s, t, card.selectionKind))) throw new Error("scene_gives_the_answer_away");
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
    retryPrompt: `${prompt}\nImportant: neither the situation, the goal nor the opening line may contain "${target(card)}" or a form of it.`,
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
// The order the model writes the verdict in: it first restates what the learner meant, then judges.
export const JUDGE_ORDER = ["reading", "expressionUse", "usedWords", "meaningConveyed", "meaningWords", "feedback", "betterVersion"] as const;

// The two quotes are required (empty when they do not apply): a model that may leave them out often does.
// `forCloud` adds propertyOrdering, a hint that only Gemini understands; the on-device model gets the plain schema.
export const judgeSchema = (opts: { forCloud?: boolean } = {}) =>
  Schema.object({
    properties: {
      reading: Schema.string(),
      expressionUse: Schema.enumString({ enum: ["correct", "incorrect", "not_used"] }),
      usedWords: Schema.string(),
      meaningConveyed: Schema.enumString({ enum: ["yes", "no"] }),
      meaningWords: Schema.string(),
      feedback: Schema.string(),
      betterVersion: Schema.string(),
    },
    ...(opts.forCloud ? { propertyOrdering: [...JUDGE_ORDER] } : {}),
  });

const judgeOutput = z.object({
  reading: z.string().trim().max(300).default(""),
  expressionUse: z.enum(["correct", "incorrect", "not_used"]),
  usedWords: z.string().trim().max(200).nullish(),
  meaningConveyed: z.enum(["yes", "no"]),
  meaningWords: z.string().trim().max(200).nullish(),
  feedback: z.string().trim().min(1).max(400),
  betterVersion: z.string().trim().max(240).default(""),
});
export type Verdict = Judgement & { reading: string; feedback: string; betterVersion: string };

// What a good use looks like for each type of expression, so the verdict asks the right question.
const USE_NOTE: Record<string, string> = {
  vocabulary: "It is a word: check that it is the right word for this moment, with its intended meaning.",
  idiom: "It is an idiom: check that it is used with its figurative meaning, not a literal one.",
  expression: "It is an expression: check that it does the job this expression is for in this situation.",
  slang: "It is slang: check that the meaning is right and the tone suits the situation. Slang at a formal moment does not fit.",
};
const KIND_NOTE: Record<string, string> = {
  phrase: " Check that the phrase is used as a whole, not just some of its words.",
  word: " Another tense or number of the word is fine if it is used correctly in that form.",
};

export function buildJudgePrompt(scene: Scene, card: TalkCard, lines: readonly Line[]): string {
  const t = target(card);
  return [
    `You are a kind English speaking coach. A learner just had a spoken conversation to practise using an expression. The text below was typed by speech recognition, so tiny mishearings are possible.`,
    `Expression: "${t}" (type: ${card.category}; meaning: ${card.meaningEn}).`,
    `${USE_NOTE[card.category] ?? ""}${KIND_NOTE[card.selectionKind] ?? ""}`.trim(),
    `Situation: ${scene.situation} The partner was ${scene.partnerName}, ${scene.partnerRole}.`,
    `What the learner needed to get across: ${scene.goal || card.meaningEn}`,
    ``,
    transcript(lines, scene.partnerName),
    ``,
    `Judge the learner's whole answer, not only whether the words appear. The learner is practising speaking English: the answer must be in English, make sense in this situation, and use the expression as a natural part of a sentence. If their lines are mostly another language, a mix of languages, or words that make no sense (speech recognition may produce nonsense when someone speaks another language), the expression was not used correctly, even if its words appear. Never name the other language: in writing you cannot tell, for example, Urdu from Hindi, so just say "another language".`,
    ``,
    `How to judge the expression:`,
    `1. First work out what the learner actually meant, in plain English, with any negation or question resolved. Example: "It is not outside my wheelhouse" means "This is within my skills".`,
    `2. Then ask whether they applied the expression's meaning correctly in the way they used it. The expression may appear in any normal grammatical frame, and all of these are fine: another tense or number (told, telling), a different pronoun or determiner (my, his, the team's), negation or double negation ("not outside my wheelhouse"), a question, a conditional or modal, reported speech, the passive, extra words inside it ("way outside", "a bit outside"), and a different word order. Do not mark an answer wrong only because it does not look like the dictionary form.`,
    `3. One exception: a few expressions only work in one polarity (such as "not bat an eye" or "not lift a finger"). Using those the wrong way round is incorrect.`,
    ``,
    `Refer to the expression by its words, never as "the target". Return:`,
    `- reading: one plain-English sentence saying what the learner meant (step 1).`,
    `- expressionUse: "correct" if the learner used the expression, in any of the frames above, with its meaning applied rightly in an English sentence that fits this situation. "incorrect" only if its words appear but it is used wrongly (wrong meaning, literal where it should be figurative, it does not fit, or the answer around it is not English or makes no sense). "not_used" if it does not appear in their lines.`,
    `- usedWords: the learner's own words around the expression, copied exactly from their lines, or an empty string if expressionUse is "not_used".`,
    `- meaningConveyed: "yes" only if the learner clearly got the goal above across to the partner, in English, with or without the expression. Otherwise "no". Do not say "yes" for something merely related, or for words that are not English.`,
    `- meaningWords: if meaningConveyed is "yes", the learner's own words that did it, copied exactly from their lines. Otherwise an empty string. Never invent words they did not say.`,
    `- feedback: one or two short, specific, encouraging sentences. Mention what worked and one thing to improve. No lists.`,
    `- betterVersion: one natural sentence they could have said in this situation using the expression "${t}".`,
  ].filter(Boolean).join("\n");
}

export function validateVerdict(raw: unknown, lines: readonly Line[]): Verdict {
  let obj: unknown = raw;
  if (typeof raw === "string") { try { obj = JSON.parse(raw); } catch { throw new Error("invalid_format"); } }
  const r = judgeOutput.safeParse(obj);
  if (!r.success) throw new Error("invalid_verdict");
  // The model may only point to words the learner really said.
  const quote = (w: string | null | undefined) => (w && saidIn(lines, w) ? w.trim() : null);
  return { ...r.data, usedWords: quote(r.data.usedWords), meaningWords: quote(r.data.meaningWords) };
}

export async function judge({ app, scene, card, lines }: { app: FirebaseApp; scene: Scene; card: TalkCard; lines: readonly Line[] }): Promise<Verdict> {
  const config = structuredConfig(judgeSchema(), judgeSchema({ forCloud: true }));
  const { value } = await askHybrid({
    hybrid: getGenerativeModel(getAi(app), config),
    cloud: cloudOnly(app, config.inCloudParams),
    prompt: buildJudgePrompt(scene, card, lines),
    parse: (t) => validateVerdict(t, lines),
  });
  return value;
}
