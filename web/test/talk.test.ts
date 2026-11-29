import { afterEach, describe, expect, it, vi } from "vitest";
import { AIError, AIErrorCode } from "firebase/ai";
import { streamHybrid, type StreamAskable } from "@/ai/hybrid";
import { buildJudgePrompt, buildReplyPrompt, buildScenePrompt, JUDGE_ORDER, judgeSchema, SCENE_ORDER, sceneSchema, structuredConfig, validateScene, validateVerdict, type Scene, type TalkCard } from "@/ai/conversation";
import { menuFor, SEEDS } from "@/lib/scenarios";
import { createSpeaker, listenOnce, pickVoice, QUIET_LIMIT_MS, speak, takeSentences } from "@/lib/speech";
import { buildHints, headline, hideTerm, learnerLines, marked, outcomeOf, ratingOf, saidIn, type Judgement, type Line } from "@/lib/talk";
import { termRanges, usesTerm } from "@/lib/usesTerm";

const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const card: TalkCard = { selectedText: "smooth things over", selectionKind: "phrase", category: "idiom", meaningEn: "to fix a disagreement and make people calm again" };
const scene: Scene = { situation: "You are at the office. Your coworker looks upset.", goal: "Tell your coworker you will fix things with the client.", partnerName: "Maya", partnerRole: "your coworker", openingLine: "Hey, do you have a minute?", seedKey: "coffee-machine", setting: "x" };

describe("scenarios", () => {
  it("offers every setting, in random order, when nothing was used lately", () => {
    const menu = menuFor("idiom", [], [], seeded(2));
    expect(menu.map((m) => m.key).sort()).toEqual(SEEDS.map((m) => m.key).sort());
    expect(menu.map((m) => m.key)).not.toEqual(SEEDS.map((m) => m.key)); // shuffled
  });
  it("leaves out what this card and the app used lately", () => {
    const menu = menuFor("idiom", ["a1", "job-interview", "doctor", "gym", "older"], ["roommate", "party", "landlord", "x"], seeded(5)).map((m) => m.key);
    for (const k of ["job-interview", "doctor", "gym", "roommate", "party", "landlord"]) expect(menu).not.toContain(k);
    expect(menu).toContain("hotel-desk");
    expect(menu).toHaveLength(SEEDS.length - 6); // "older" and "x" are past the memory
  });
  it("rotates: a setting that was just used for this card is not offered again until others have had a turn", () => {
    const used: string[] = [];
    const picks: string[] = [];
    for (let i = 0; i < 5; i++) {
      const menu = menuFor("idiom", used, used, seeded(i + 1)).map((m) => m.key);
      for (const k of used.slice(0, 3)) expect(menu).not.toContain(k);
      const best = menu.includes("doctor") ? "doctor" : menu[0]!; // pretend the model always prefers the doctor's office
      picks.push(best);
      used.unshift(best);
    }
    expect(picks[0]).toBe("doctor");
    expect(picks.slice(1, 4)).not.toContain("doctor");
    expect(new Set(picks.slice(0, 4)).size).toBe(4);
  });
  it("offers slang only casual settings, and never runs short", () => {
    const menu = menuFor("slang", [], [], seeded(3));
    expect(menu.every((m) => m.tone === "casual")).toBe(true);
    const casual = SEEDS.filter((m) => m.tone === "casual").map((m) => m.key);
    expect(menuFor("slang", casual.slice(0, 4), casual.slice(4, 7), seeded(3)).length).toBeGreaterThanOrEqual(8);
  });
  it("still offers a menu when most settings were used lately, but never the one just used for this card", () => {
    const m = menuFor("slang", SEEDS.map((x) => x.key), SEEDS.map((x) => x.key), seeded(1)).map((x) => x.key);
    expect(m.length).toBeGreaterThanOrEqual(8);
    expect(m).not.toContain(SEEDS[0]!.key);
  });
  it("has plenty of different real-world settings", () => {
    expect(new Set(SEEDS.map((x) => x.key)).size).toBe(SEEDS.length);
    expect(SEEDS.length).toBeGreaterThanOrEqual(25);
  });
});

describe("the scene", () => {
  const menu = [SEEDS[0]!, SEEDS[7]!, SEEDS[16]!];
  const raw = (over: object = {}) => JSON.stringify({ settingKey: SEEDS[7]!.key, situation: "You are at a restaurant. Your order came out wrong.", goal: "Tell the waiter the order is wrong and ask for a fix.", partnerName: "Sam", partnerRole: "the waiter", openingLine: "I'm so sorry, the dish was wrong. How would you like to handle this?", ...over });
  it("tells the model only the expression, its type and meaning, and the menu", () => {
    const p = buildScenePrompt(card, menu);
    expect(p).toContain('"smooth things over" (type: idiom; meaning: to fix a disagreement and make people calm again)');
    for (const s of menu) expect(p).toContain(`${s.key} (${s.tone}): ${s.setting}`);
    expect(p).toMatch(/pick the ONE setting below/);
    expect(p).toMatch(/Never put the expression/);
    expect(p).not.toMatch(/first met|video|Do not reuse/i); // no saved line, no title
  });
  it("chooses by the moment the expression is for, and by tone, before it writes anything", () => {
    const p = buildScenePrompt(card, menu);
    expect(p).toMatch(/work out the moment this expression is for/);
    expect(p).toMatch(/The moment fits/);
    expect(p).toMatch(/A native speaker would really say it there, in the tone of that setting/);
    expect(p).toMatch(/casual expression does not go in a formal setting/);
    expect(p).toMatch(/only answer a factual question/);
    expect(p.indexOf("- moment:")).toBeLessThan(p.indexOf("- settingKey:")); // the moment is asked for first
    const order = Object.keys((sceneSchema(menu) as unknown as { toJSON(): { properties: object } }).toJSON().properties);
    expect(order.slice(0, 3)).toEqual(["moment", "settingKey", "situation"]);
  });
  it("tells only the cloud model the key order, and sends the on-device model the plain schema", () => {
    const json = (x: unknown) => (x as { toJSON(): Record<string, unknown> }).toJSON();
    const cfg = structuredConfig(sceneSchema(menu), sceneSchema(menu, { forCloud: true }));
    const cloud = json(cfg.inCloudParams.generationConfig.responseSchema);
    const device = json(cfg.onDeviceParams.promptOptions!.responseConstraint);
    expect(cloud.propertyOrdering).toEqual([...SCENE_ORDER]);
    expect(Object.keys(cloud.properties as object)).toEqual([...SCENE_ORDER]);
    expect(device).not.toHaveProperty("propertyOrdering");
    expect(Object.keys(device.properties as object)).toEqual([...SCENE_ORDER]); // the same keys, in the same order
    expect(cloud.required).toEqual(device.required);
    expect(cfg.inCloudParams.generationConfig.responseMimeType).toBe("application/json");
  });
  it("puts the learner in the position the moment belongs to, not the opposite one", () => {
    const p = buildScenePrompt(card, menu);
    expect(p).toMatch(/Put the learner in the position the moment belongs to, not the opposite one/);
    expect(p).toMatch(/beyond your skills, the learner is the one who lacks the skill/);
    expect(p).toMatch(/the learner's position in it/);
  });
  it("makes the visible situation state the facts that decide what the learner should say", () => {
    const p = buildScenePrompt(card, menu);
    expect(p).toMatch(/state every fact about the learner that decides what they should say/);
    expect(p).toMatch(/never has to guess/);
    expect(p).toMatch(/say outright that you have never done this kind of work/);
    expect(p).toMatch(/Never leave open whether the learner can or cannot, knows or does not know, agrees or disagrees/);
    expect(p).toMatch(/may only use facts that are stated in your situation/);
  });
  it("does not keep the moment (it only guides the choice) and does not require it", () => {
    expect(validateScene(raw({ moment: "voicing a hunch" }), card, menu)).not.toHaveProperty("moment");
    expect(validateScene(raw(), card, menu).seedKey).toBe(SEEDS[7]!.key);
  });
  it("asks for a goal written for this situation, one that never contains the expression", () => {
    const p = buildScenePrompt(card, menu);
    expect(p).toMatch(/goal: one sentence, written for this exact situation/);
    expect(p).toMatch(/never uses the expression/);
    expect(p).toMatch(/figurative/); // the note for an idiom
    expect(validateScene(raw(), card, menu).goal).toBe("Tell the waiter the order is wrong and ask for a fix.");
  });
  it("rejects a goal that hands the answer over, unless lenient", () => {
    const bad = raw({ goal: "Say you want to smooth things over." });
    expect(() => validateScene(bad, card, menu)).toThrow("scene_gives_the_answer_away");
    expect(validateScene(bad, card, menu, { lenient: true }).goal).toContain("smooth things over");
  });
  it("copes with a missing goal (the verdict then uses the meaning)", () => {
    expect(validateScene(raw({ goal: undefined }), card, menu).goal).toBe("");
  });
  it("uses the setting the model named, or the first on the menu if the name is not on it", () => {
    expect(validateScene(raw(), card, menu).seedKey).toBe(SEEDS[7]!.key);
    expect(validateScene(raw({ settingKey: "not-a-setting" }), card, menu).seedKey).toBe(menu[0]!.key);
  });
  it("rejects a scene that hands the answer over, unless lenient", () => {
    const bad = raw({ openingLine: "Can you help me smooth things over with my boss?" });
    expect(() => validateScene(bad, card, menu)).toThrow("scene_gives_the_answer_away");
    expect(validateScene(bad, card, menu, { lenient: true }).openingLine).toContain("smooth things over");
  });
  it("rejects an unusable answer", () => {
    expect(() => validateScene("nope", card, menu)).toThrow();
    expect(() => validateScene(raw({ openingLine: "" }), card, menu)).toThrow();
  });
});

describe("the partner", () => {
  const lines: Line[] = [{ who: "partner", text: "Hey, do you have a minute?" }, { who: "learner", text: "Sure, what's up?" }];
  it("speaks briefly, stays in role, and does not teach", () => {
    const p = buildReplyPrompt(scene, card, lines, false);
    expect(p).toMatch(/one or two short/);
    expect(p).toMatch(/Never mention being an AI/);
    expect(p).toContain("Maya: Hey, do you have a minute?");
    expect(p).toContain("Learner: Sure, what's up?");
    expect(p).toMatch(/Never use the words "smooth things over" yourself/);
  });
  it("closes the conversation on the last turn", () => {
    expect(buildReplyPrompt(scene, card, lines, true)).toMatch(/last thing you say/);
    expect(buildReplyPrompt(scene, card, lines, false)).not.toMatch(/last thing you say/);
  });
});

describe("the verdict", () => {
  const lines: Line[] = [{ who: "learner", text: "I want to patch things up with her." }];
  const raw = (over: object = {}) => JSON.stringify({ reading: "She wants to make peace with her.", expressionUse: "not_used", usedWords: "", meaningConveyed: "yes", meaningWords: "patch things up with her", feedback: "Good, natural reply.", betterVersion: "I'll try to smooth things over.", ...over });
  it("keeps a quote only if the learner really said it", () => {
    expect(validateVerdict(raw(), lines).meaningWords).toBe("patch things up with her");
    expect(validateVerdict(raw({ meaningWords: "make amends" }), lines).meaningWords).toBeNull();
    expect(validateVerdict(raw({ meaningWords: undefined }), lines).meaningWords).toBeNull();
    expect(validateVerdict(raw({ expressionUse: "incorrect", usedWords: "patch things up" }), lines).usedWords).toBe("patch things up");
    expect(validateVerdict(raw({ expressionUse: "incorrect", usedWords: "something else" }), lines).usedWords).toBeNull();
  });
  it("rejects an unusable verdict", () => {
    expect(() => validateVerdict(raw({ expressionUse: "great" }), lines)).toThrow();
    expect(() => validateVerdict(raw({ meaningConveyed: "partly" }), lines)).toThrow();
    expect(() => validateVerdict("nope", lines)).toThrow();
  });
  it("asks the judge about the goal and this type of expression", () => {
    const p = buildJudgePrompt(scene, card, lines);
    expect(p).toContain("What the learner needed to get across: Tell your coworker you will fix things with the client.");
    expect(p).toContain("(type: idiom;");
    expect(p).toMatch(/figurative meaning, not a literal one/);
    expect(p).toMatch(/Check that the phrase is used as a whole/);
    expect(p).toMatch(/copied exactly from their lines/);
    expect(p).toMatch(/Judge the learner's whole answer, not only whether the words appear/);
    expect(p).toMatch(/must be in English, make sense in this situation/);
    expect(p).toMatch(/mostly another language, a mix of languages/);
    expect(p).toMatch(/even if its words appear/);
    expect(p).toMatch(/Never name the other language/);
  });
  it("tells the judge that other grammatical frames are fine, including negation, and what to do about one-way expressions", () => {
    const p = buildJudgePrompt(scene, card, lines);
    expect(p).toMatch(/First work out what the learner actually meant, in plain English, with any negation or question resolved/);
    expect(p).toContain('"It is not outside my wheelhouse" means "This is within my skills"');
    for (const frame of ["another tense or number", "a different pronoun or determiner", "negation or double negation", "a question", "a conditional or modal", "reported speech", "the passive", "extra words inside it", "a different word order"]) expect(p).toContain(frame);
    expect(p).toMatch(/Do not mark an answer wrong only because it does not look like the dictionary form/);
    expect(p).toMatch(/only work in one polarity \(such as "not bat an eye"/);
    expect(p.indexOf("- reading:")).toBeLessThan(p.indexOf("- expressionUse:")); // restate first, then judge
  });
  it("writes the reading first, requires both quotes (empty when they do not apply), and orders keys for the cloud only", () => {
    const json = (x: unknown) => (x as { toJSON(): Record<string, unknown> }).toJSON();
    const plain = json(judgeSchema()), cloud = json(judgeSchema({ forCloud: true }));
    expect(Object.keys(plain.properties as object)).toEqual([...JUDGE_ORDER]);
    expect(plain.required).toEqual([...JUDGE_ORDER]);       // nothing is optional, so the quotes cannot be left out
    expect(plain).not.toHaveProperty("propertyOrdering");
    expect(cloud.propertyOrdering).toEqual([...JUDGE_ORDER]);
  });
  it("treats an empty quote as no quote, and keeps the reading", () => {
    const v = validateVerdict(raw({ usedWords: "", meaningConveyed: "no", meaningWords: "" }), lines);
    expect(v.usedWords).toBeNull();
    expect(v.meaningWords).toBeNull();
    expect(v.reading).toBe("She wants to make peace with her.");
    expect(validateVerdict(raw({ reading: undefined }), lines).reading).toBe(""); // a missing reading is tolerated
  });
  it("gives each type its own question, and falls back to the meaning when a scene has no goal", () => {
    const word = { ...card, category: "vocabulary", selectionKind: "word", selectedText: "groggy" };
    const slang = { ...card, category: "slang" };
    expect(buildJudgePrompt(scene, word, lines)).toMatch(/It is a word: .*right word.*Another tense or number of the word is fine/);
    expect(buildJudgePrompt(scene, slang, lines)).toMatch(/Slang at a formal moment does not fit/);
    expect(buildJudgePrompt({ ...scene, goal: "" }, card, lines)).toContain(`What the learner needed to get across: ${card.meaningEn}`);
  });
});

describe("the outcome is decided by the model's reading of the whole answer", () => {
  const said = (t: string): Line[] => [{ who: "partner", text: "Hi" }, { who: "learner", text: t }];
  const verdict = (over: Partial<Judgement> = {}): Judgement => ({ expressionUse: "not_used", usedWords: null, meaningConveyed: "no", meaningWords: null, ...over });
  const correct = verdict({ expressionUse: "correct" });
  it("credits the expression only when its words are there and the model says it was used correctly", () => {
    expect(outcomeOf(said("I will smooth things over tomorrow"), "smooth things over", "phrase", correct)).toBe("used");
    expect(outcomeOf(said("She smoothed things over quickly"), "smooth things over", "phrase", correct)).toBe("used");
  });
  it("finding the words is not enough: a model that says the use was wrong, or not really there, gives no credit", () => {
    const line = said("monkey see monkey do mera dost bohat acha hai"); // the expression inside another language
    expect(outcomeOf(line, "monkey see, monkey do", "phrase", verdict({ expressionUse: "incorrect" }))).toBe("misused");
    expect(outcomeOf(line, "monkey see, monkey do", "phrase", verdict({ expressionUse: "not_used" }))).toBe("missed");
    expect(outcomeOf(line, "monkey see, monkey do", "phrase", correct)).toBe("used"); // only the model's own "correct" gives credit
  });
  it("a wrong use is a wrong use with or without a quote", () => {
    const line = said("Something tells me I went to the store yesterday");
    expect(outcomeOf(line, "something tells me", "phrase", verdict({ expressionUse: "incorrect", usedWords: "I went to the store yesterday" }))).toBe("misused");
    expect(outcomeOf(line, "something tells me", "phrase", verdict({ expressionUse: "incorrect" }))).toBe("misused");
  });
  it("never lets the model turn 'not said' into 'used'", () => {
    expect(outcomeOf(said("Nothing really"), "smooth things over", "phrase", correct)).toBe("missed");
    expect(outcomeOf(said("Nothing really"), "smooth things over", "phrase", verdict({ expressionUse: "incorrect" }))).toBe("missed");
  });
  it("counts the idea got across only when the model quotes words the learner said", () => {
    const v = verdict({ meaningConveyed: "yes", meaningWords: "patch things up" });
    expect(outcomeOf(said("I want to patch things up"), "smooth things over", "phrase", v)).toBe("idea");
    expect(outcomeOf(said("I want to talk to her"), "smooth things over", "phrase", v)).toBe("missed"); // the quote is not in what was said
    expect(outcomeOf(said("I want to patch things up"), "smooth things over", "phrase", verdict({ meaningConveyed: "yes" }))).toBe("missed"); // no quote
    expect(outcomeOf(said("I want to patch things up"), "smooth things over", "phrase", verdict())).toBe("missed");
  });
  it("without a verdict nothing is credited and nothing is recorded", () => {
    expect(outcomeOf(said("I will smooth things over tomorrow"), "smooth things over", "phrase", null)).toBe("unchecked");
    expect(outcomeOf(said("I want to patch things up"), "smooth things over", "phrase", null)).toBe("unchecked");
  });
  it("only a correct use counts as good", () => {
    expect([ratingOf("used"), ratingOf("idea"), ratingOf("misused"), ratingOf("missed")]).toEqual(["good", "again", "again", "again"]);
  });
  it("has a headline for each outcome", () => {
    expect(["used", "idea", "misused", "missed", "unchecked"].map((o) => headline(o as never))).toEqual(["You used it", "Right idea, different words", "Used, but it didn't fit here", "Not this time", "We couldn't check this one"]);
  });
  it("checks quotes without caring about capitals or punctuation", () => {
    expect(saidIn(said("Well, I'll Patch things up!"), "patch things up")).toBe(true);
    expect(saidIn(said("Hello"), "hi")).toBe(false);
    expect(saidIn(said("Hello"), null)).toBe(false);
  });
  it("lists only the learner's lines, and marks the words used", () => {
    expect(learnerLines(said("Hello"))).toEqual(["Hello"]);
    const parts = marked("I will smooth things over now", "smooth things over");
    expect(parts.filter((p) => p.on).map((p) => p.text).join(" ")).toBe("smooth things over");
    expect(parts.map((p) => p.text).join("")).toBe("I will smooth things over now");
    expect(termRanges("nothing here", "groggy")).toEqual([]);
    expect(termRanges("I wanted to break the ice, so I came", "break the ice").map(([x, y]) => "I wanted to break the ice, so I came".slice(x, y))).toEqual(["break the ice"]);
    expect(termRanges("She was groggy and then groggier", "groggy").length).toBe(2);
  });
});

describe("other forms of the same words count as the words", () => {
  it("accepts another tense, a plural, and an irregular verb", () => {
    for (const s of ["Something told me this would happen.", "Something is telling me we will win.", "Something tells me we will win."]) expect(usesTerm(s, "Something tells me", "phrase")).toBe(true);
    expect(usesTerm("She got cold feet.", "get cold feet", "phrase")).toBe(true);
    expect(usesTerm("He broke the ice with a joke.", "break the ice", "phrase")).toBe(true);
    expect(usesTerm("She carries it. They carried it.", "carry", "word")).toBe(true);
    expect(usesTerm("The watches were broken.", "watch", "word")).toBe(true);
  });
  it("still does not accept other words", () => {
    expect(usesTerm("I have a feeling we're going to win.", "Something tells me", "phrase")).toBe(false);
    expect(usesTerm("Tell me what you think.", "Something tells me", "phrase")).toBe(true); // the words are there: whether the use is right is the model's question
    expect(usesTerm("I felt sleepy.", "groggy", "word")).toBe(false);
  });
});

describe("speaking in sentences", () => {
  it("splits streamed text into whole sentences and keeps the growing end", () => {
    expect(takeSentences("Hi there. How are you")).toEqual({ sentences: ["Hi there."], rest: "How are you" });
    expect(takeSentences("Really? Yes! Okay. Go")).toEqual({ sentences: ["Really?", "Yes!", "Okay."], rest: "Go" });
    expect(takeSentences("No end yet")).toEqual({ sentences: [], rest: "No end yet" });
  });
  it("does not split after Dr. or Mr.", () => {
    expect(takeSentences("Ask Dr. Lee about it. Then call")).toEqual({ sentences: ["Ask Dr. Lee about it."], rest: "Then call" });
  });
  it("prefers a voice that runs on the device", () => {
    const v = [{ name: "online", lang: "en-US", localService: false }, { name: "local", lang: "en-GB", localService: true }, { name: "fr", lang: "fr-FR", localService: true }];
    expect(pickVoice(v)?.name).toBe("local");
    expect(pickVoice([{ name: "fr", lang: "fr-FR", localService: true }])).toBeNull();
    expect(pickVoice([{ name: "online", lang: "en-US", localService: false }])?.name).toBe("online");
  });
});

describe("browser speech, with a stand-in", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubSynthesis(log: string[]) {
    class U { text: string; lang = ""; rate = 1; voice = null; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(t: string) { this.text = t; } }
    vi.stubGlobal("SpeechSynthesisUtterance", U);
    vi.stubGlobal("speechSynthesis", { getVoices: () => [], cancel: () => log.push("cancel"), speak: (u: U) => { log.push(u.text); setTimeout(() => u.onend?.(), 1); } });
  }

  it("speaks sentences one after another, in order, as they arrive", async () => {
    const log: string[] = [];
    stubSynthesis(log);
    const s = createSpeaker();
    s.push("Hello there. How a");
    s.push("re you today? Fine");
    await s.finish();
    expect(log).toEqual(["Hello there.", "How are you today?", "Fine"]);
  });
  it("does nothing for empty text", async () => {
    const log: string[] = [];
    stubSynthesis(log);
    await speak("   ");
    expect(log).toEqual([]);
  });

  class Rec {
    static all: Rec[] = [];
    static get last() { return Rec.all[Rec.all.length - 1]!; }
    lang = ""; continuous = false; interimResults = false; maxAlternatives = 0; processLocally?: boolean; phrases?: unknown[];
    onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
    started = false; stopped = false; aborted = false;
    constructor() { Rec.all.push(this); }
    start() { this.started = true; }
    stop() { this.stopped = true; setTimeout(() => this.onend?.(), 5); } // the browser finishes up, then ends
    abort() { this.aborted = true; }
    static available = async () => "available";
    // test helpers: what the browser would deliver
    say(parts: [string, boolean][]) { this.onresult?.({ resultIndex: 0, results: parts.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) }); }
    endByItself() { this.onend?.(); }
  }
  const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

  it("listens in one continuous session, on the device when the pack is installed, favouring the target phrase", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    vi.stubGlobal("SpeechRecognitionPhrase", class { constructor(public phrase: string, public boost: number) {} });
    const l = listenOnce({ phrases: ["smooth things over"] });
    await tick();
    expect(Rec.last.processLocally).toBe(true);
    expect(Rec.last.continuous).toBe(true);
    expect(Rec.last.interimResults).toBe(true);
    expect(Rec.last.phrases).toHaveLength(1);
    l.cancel();
  });
  it("does not end on a pause: only finish() ends the turn, and the last words are kept", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const interim: string[] = [];
    const l = listenOnce({ onInterim: (t) => interim.push(t) });
    let resolved = false; void l.done.then(() => { resolved = true; });
    await tick();
    Rec.last.say([["I will smooth", false]]);
    Rec.last.say([["I will smooth things over", true]]);
    await tick(30);
    expect(resolved).toBe(false);          // a pause, however long, does not end the turn
    Rec.last.say([["I will smooth things over", true], [" and then some", false]]);
    l.finish();
    expect(await l.done).toEqual({ kind: "speech", text: "I will smooth things over and then some" });
    expect(Rec.last.stopped).toBe(true);   // stopped properly, so the browser can finish the last words
    expect(interim[0]).toBe("I will smooth");
  });
  it("tapping done before saying anything is a silent turn", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const l = listenOnce();
    await tick();
    l.finish();
    expect(await l.done).toEqual({ kind: "silence" });
  });
  it("starts a new session when the browser stops one, and keeps the words already heard", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const interim: string[] = [];
    const l = listenOnce({ onInterim: (t) => interim.push(t) });
    await tick();
    const first = Rec.last;
    first.say([["I was thinking", true], [" about the", false]]); // the last words were not final when the browser stopped
    first.endByItself();
    await tick(120);
    expect(Rec.all).toHaveLength(2);       // a second session is already running
    const second = Rec.last;
    expect(second.started).toBe(true);
    expect(second.continuous).toBe(true);
    second.say([["party tomorrow", false]]);
    expect(interim.at(-1)).toBe("I was thinking about the party tomorrow"); // the screen shows one unbroken line
    second.say([["party tomorrow", true]]);
    l.finish();
    expect(await l.done).toEqual({ kind: "speech", text: "I was thinking about the party tomorrow" });
  });
  it("keeps going through quiet sessions and 'no speech' errors", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const l = listenOnce();
    let resolved = false; void l.done.then(() => { resolved = true; });
    await tick();
    Rec.last.onerror?.({ error: "no-speech" });
    Rec.last.endByItself();
    await tick(120);
    expect(resolved).toBe(false);
    expect(Rec.all).toHaveLength(2);
    Rec.last.say([["finally", true]]);
    l.finish();
    expect(await l.done).toEqual({ kind: "speech", text: "finally" });
  });
  it("reports a denied microphone, and an unsupported browser", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const l = listenOnce();
    await tick();
    Rec.last.onerror?.({ error: "not-allowed" });
    expect((await l.done).kind).toBe("denied");
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal("webkitSpeechRecognition", undefined);
    expect((await listenOnce().done).kind).toBe("error");
  });
  it("gives up if the browser keeps ending sessions at once, keeping what was heard", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const l = listenOnce();
    await tick();
    Rec.last.say([["some words", true]]);
    for (let i = 0; i < 8 && Rec.all.length < 20; i++) { Rec.last.endByItself(); await tick(100); }
    expect(await l.done).toEqual({ kind: "speech", text: "some words" });
    expect(Rec.all.length).toBeLessThan(10);
  });
  it("can be cancelled", async () => {
    Rec.all = [];
    vi.stubGlobal("SpeechRecognition", Rec);
    const l = listenOnce();
    await tick();
    l.cancel();
    expect((await l.done).kind).toBe("silence");
    expect(Rec.last.aborted).toBe(true);
  });
  it("ends by itself only after 30 seconds without new words, and new words start the wait again", async () => {
    vi.useFakeTimers();
    try {
      Rec.all = [];
      vi.stubGlobal("SpeechRecognition", Rec);
      expect(QUIET_LIMIT_MS).toBe(30_000);
      const l = listenOnce();
      let result: unknown = null; void l.done.then((r) => { result = r; });
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(20_000);
      Rec.last.say([["hello there", true]]);        // 20 s in: new words
      await vi.advanceTimersByTimeAsync(29_000);
      expect(result).toBeNull();                      // 29 s after the last words: still waiting
      await vi.advanceTimersByTimeAsync(1_500);
      expect(result).toEqual({ kind: "speech", text: "hello there" });

      const l2 = listenOnce();
      let result2: unknown = null; void l2.done.then((r) => { result2 = r; });
      await vi.advanceTimersByTimeAsync(31_000);
      expect(result2).toEqual({ kind: "silence" }); // nothing said at all
    } finally { vi.useRealTimers(); }
  });
});

describe("streaming a reply with a cloud fallback", () => {
  const chunks = (parts: string[], fail = false): StreamAskable => ({
    generateContentStream: async () => ({ stream: (async function* () { for (const p of parts) yield { text: () => p, inferenceSource: "in_cloud" }; if (fail) throw new TypeError("local model crashed"); })() }),
  });
  const failing = (e: unknown): StreamAskable => ({ generateContentStream: async () => { throw e; } });

  it("passes text through as it arrives", async () => {
    const got: string[] = [];
    const r = await streamHybrid({ hybrid: chunks(["Hel", "lo."]), cloud: () => chunks([]), prompt: "p", onText: (t) => got.push(t) });
    expect(got).toEqual(["Hel", "lo."]);
    expect(r.text).toBe("Hello.");
  });
  it("asks the cloud when the device fails before saying anything", async () => {
    const r = await streamHybrid({ hybrid: failing(new TypeError("crash")), cloud: () => chunks(["From the cloud."]), prompt: "p", onText: () => {} });
    expect(r).toEqual({ text: "From the cloud.", source: "IN_CLOUD" });
  });
  it("keeps what was already said when the device fails halfway", async () => {
    const cloud = vi.fn();
    const r = await streamHybrid({ hybrid: chunks(["Half a sentence"], true), cloud, prompt: "p", onText: () => {} });
    expect(r.text).toBe("Half a sentence");
    expect(cloud).not.toHaveBeenCalled();
  });
  it("does not retry a cloud-service error", async () => {
    const cloud = vi.fn();
    await expect(streamHybrid({ hybrid: failing(new AIError(AIErrorCode.FETCH_ERROR, "quota")), cloud, prompt: "p", onText: () => {} })).rejects.toBeInstanceOf(AIError);
    expect(cloud).not.toHaveBeenCalled();
  });
  it("asks the cloud when the device answers with nothing", async () => {
    const r = await streamHybrid({ hybrid: chunks([]), cloud: () => chunks(["Okay."]), prompt: "p", onText: () => {} });
    expect(r.text).toBe("Okay.");
  });
  it("stops when cancelled", async () => {
    let n = 0;
    const r = await streamHybrid({ hybrid: chunks(["a", "b", "c"]), cloud: () => chunks([]), prompt: "p", onText: () => { n++; }, isCancelled: () => n >= 1 });
    expect(r.text).toBe("a");
  });
});

describe("hints that never give the answer away", () => {
  const smooth = { selectedText: "smooth things over", meaningEn: "to fix a disagreement and make people calm again.", exampleSentences: ["After the fight, she smoothed things over with a small gift.", "He tried to smooth things over."], sourceSentence: "I tried to smooth things over after the fight." };
  it("gives three hints, from the idea to the shape of the answer", () => {
    const h = buildHints(smooth);
    expect(h.map((x) => x.label)).toEqual(["Idea", "Sentence", "Clue"]);
    expect(h[0]!.text).toBe("to fix a disagreement and make people calm again");
    expect(h[1]!.text).toBe("After the fight, she _____ with a small gift.");
    expect(h[2]!.text).toBe("3 words, starting with “s”");
  });
  it("never shows the expression itself, in any form", () => {
    for (const c of [smooth, { ...smooth, meaningEn: "to smooth things over after a fight" }, { selectedText: "groggy", meaningEn: "feeling groggy and weak", exampleSentences: ["I felt groggier than usual.", "She was groggy."], sourceSentence: "I'm so groggy." }]) {
      const all = buildHints(c).map((x) => x.text).join(" | ").toLowerCase();
      expect(all).not.toContain(c.selectedText.toLowerCase());
      expect(all).not.toMatch(/groggi|smoothed things/);
    }
  });
  it("hides the words if the meaning itself uses them", () => {
    expect(buildHints({ selectedText: "groggy", meaningEn: "feeling groggy and weak", exampleSentences: [], sourceSentence: "" })[0]!.text).toBe("feeling … and weak");
  });
  it("describes a single word by its length and first letter", () => {
    expect(buildHints({ selectedText: "Groggy.", meaningEn: "sleepy", exampleSentences: [], sourceSentence: "" }).at(-1)!.text).toBe("1 word, 6 letters, starting with “G”");
  });
  it("falls back to the saved subtitle for the gap sentence, and skips it when nothing can be blanked", () => {
    const onlySource = buildHints({ ...smooth, exampleSentences: ["An unrelated sentence."] });
    expect(onlySource.find((x) => x.label === "Sentence")!.text).toBe("I tried to _____ after the fight.");
    const none = buildHints({ ...smooth, exampleSentences: [], sourceSentence: "Nothing here." });
    expect(none.map((x) => x.label)).toEqual(["Idea", "Clue"]);
  });
  it("blanks every use of the expression", () => {
    expect(hideTerm("Break the ice, then break the ice again.", "break the ice", "_____")).toBe("_____, then _____ again.");
  });
});
