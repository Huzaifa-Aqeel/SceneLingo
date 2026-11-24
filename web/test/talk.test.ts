import { afterEach, describe, expect, it, vi } from "vitest";
import { AIError, AIErrorCode } from "firebase/ai";
import { streamHybrid, type StreamAskable } from "@/ai/hybrid";
import { buildReplyPrompt, buildScenePrompt, validateScene, validateVerdict, type Scene, type TalkCard } from "@/ai/conversation";
import { menuFor, SEEDS } from "@/lib/scenarios";
import { createSpeaker, listenOnce, pickVoice, speak, takeSentences } from "@/lib/speech";
import { buildHints, hideTerm, learnerLines, marked, outcomeOf, ratingOf, type Line } from "@/lib/talk";
import { termRanges } from "@/lib/usesTerm";

const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const card: TalkCard = { selectedText: "smooth things over", selectionKind: "phrase", category: "idiom", meaningEn: "to fix a disagreement and make people calm again" };
const scene: Scene = { situation: "You are at the office. Your coworker looks upset.", partnerName: "Maya", partnerRole: "your coworker", openingLine: "Hey, do you have a minute?", seedKey: "coffee-machine", setting: "x" };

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
  const raw = (over: object = {}) => JSON.stringify({ settingKey: SEEDS[7]!.key, situation: "You are at a restaurant. Your order came out wrong.", partnerName: "Sam", partnerRole: "the waiter", openingLine: "I'm so sorry, the dish was wrong. How would you like to handle this?", ...over });
  it("tells the model only the expression, its type and meaning, and the menu", () => {
    const p = buildScenePrompt(card, menu);
    expect(p).toContain('"smooth things over" (type: idiom; meaning: to fix a disagreement and make people calm again)');
    for (const s of menu) expect(p).toContain(`${s.key}: ${s.setting}`);
    expect(p).toMatch(/Pick the ONE where/);
    expect(p).toMatch(/Never put the expression/);
    expect(p).not.toMatch(/first met|video|Do not reuse/i); // no saved line, no title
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
  const raw = (over: object = {}) => JSON.stringify({ understoodSituation: "yes", similarExpression: "patch things up", fit: "natural", feedback: "Good, natural reply.", betterVersion: "I'll try to smooth things over.", ...over });
  it("keeps a similar expression only if the learner really said it", () => {
    expect(validateVerdict(raw(), lines).similarExpression).toBe("patch things up");
    expect(validateVerdict(raw({ similarExpression: "make amends" }), lines).similarExpression).toBeNull();
    expect(validateVerdict(raw({ similarExpression: undefined }), lines).similarExpression).toBeNull();
  });
  it("rejects an unusable verdict", () => {
    expect(() => validateVerdict(raw({ fit: "great" }), lines)).toThrow();
    expect(() => validateVerdict("nope", lines)).toThrow();
  });
});

describe("the outcome is decided by what was said", () => {
  const said = (t: string): Line[] => [{ who: "partner", text: "Hi" }, { who: "learner", text: t }];
  it("counts the words used, in a normal form, as used", () => {
    expect(outcomeOf(said("I will smooth things over tomorrow"), "smooth things over", "phrase", null)).toBe("used");
    expect(outcomeOf(said("She smoothed things over quickly"), "smooth things over", "phrase", null)).toBe("used");
  });
  it("counts a similar expression, but only if the model named one", () => {
    expect(outcomeOf(said("I want to patch things up"), "smooth things over", "phrase", "patch things up")).toBe("similar");
    expect(outcomeOf(said("I want to patch things up"), "smooth things over", "phrase", null)).toBe("missed");
  });
  it("does not trust the model that the words were used when they were not", () => {
    expect(outcomeOf(said("Nothing really"), "smooth things over", "phrase", "smooth things over")).toBe("similar"); // only a similar one, never "used"
  });
  it("rates used and similar as good, and missed as again", () => {
    expect([ratingOf("used"), ratingOf("similar"), ratingOf("missed")]).toEqual(["good", "good", "again"]);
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
    static last: Rec;
    lang = ""; continuous = true; interimResults = false; maxAlternatives = 0; processLocally?: boolean; phrases?: unknown[];
    onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
    started = false;
    constructor() { Rec.last = this; }
    start() { this.started = true; }
    stop() { this.onend?.(); }
    abort() { this.onend?.(); }
    static available = async () => "available";
  }
  const result = (text: string, isFinal: boolean) => ({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it("listens for one utterance, on the device when the pack is installed, favouring the target phrase", async () => {
    vi.stubGlobal("SpeechRecognition", Rec);
    vi.stubGlobal("SpeechRecognitionPhrase", class { constructor(public phrase: string, public boost: number) {} });
    const interim: string[] = [];
    const l = listenOnce({ phrases: ["smooth things over"], onInterim: (t) => interim.push(t) });
    await tick();
    expect(Rec.last.processLocally).toBe(true);
    expect(Rec.last.continuous).toBe(false);
    expect(Rec.last.phrases).toHaveLength(1);
    Rec.last.onresult?.(result("I will smooth", false));
    Rec.last.onresult?.(result("I will smooth things over", true));
    expect(await l.done).toEqual({ kind: "speech", text: "I will smooth things over" });
    expect(interim[0]).toBe("I will smooth");
  });
  it("reports silence, a denied microphone, and other errors", async () => {
    vi.stubGlobal("SpeechRecognition", Rec);
    for (const [error, kind] of [["no-speech", "silence"], ["not-allowed", "denied"], ["audio-capture", "error"]] as const) {
      const l = listenOnce();
      await tick();
      Rec.last.onerror?.({ error });
      expect((await l.done).kind).toBe(kind);
    }
  });
  it("can be cancelled", async () => {
    vi.stubGlobal("SpeechRecognition", Rec);
    const l = listenOnce();
    await tick();
    l.cancel();
    expect((await l.done).kind).toBe("silence");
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
