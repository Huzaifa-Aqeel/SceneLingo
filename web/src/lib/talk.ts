// The logic of a spoken conversation, kept apart from the screen so it can be tested.
import { termRanges, usesTerm } from "./usesTerm";

export interface Line { who: "partner" | "learner"; text: string }

export const MAX_TURNS = 1;      // how many times the learner speaks: one answer to the opening line, then the partner closes
export const MAX_SILENCES = 2;   // quiet turns in a row before the conversation ends

export const learnerLines = (lines: readonly Line[]): string[] => lines.filter((l) => l.who === "learner").map((l) => l.text);

export function transcript(lines: readonly Line[], partnerName: string): string {
  return lines.map((l) => `${l.who === "partner" ? partnerName : "Learner"}: ${l.text}`).join("\n");
}

export type Outcome = "used" | "idea" | "misused" | "missed";

// What the judge said about the learner's lines. Both quotes are only kept when the learner really said them.
export interface Judgement {
  expressionUse: "correct" | "incorrect" | "not_used";
  usedWords: string | null;      // the learner's own words around the expression
  meaningConveyed: "yes" | "no"; // whether the learner got the goal of the scene across without the expression
  meaningWords: string | null;   // the learner's own words that did it
}

export const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();

// Did the learner really say these words? (Compared without capitals or punctuation.)
export function saidIn(lines: readonly Line[], words: string | null | undefined): boolean {
  const w = norm(words ?? "");
  return w.length > 2 && norm(learnerLines(lines).join(" . ")).includes(w);
}

// Whether the words were used is found here, in the learner's own lines. The model can only say whether the use
// was right (and must quote the learner's words around the expression for it), or whether the idea got across
// (again with a quote).
// It can never turn "not said" into "used". Without a verdict, finding the words counts as using them.
export function outcomeOf(lines: readonly Line[], target: string, kind: string, verdict: Judgement | null): Outcome {
  const found = learnerLines(lines).some((t) => usesTerm(t, target, kind));
  if (found) return verdict?.expressionUse === "incorrect" && saidIn(lines, verdict.usedWords) && usesTerm(verdict.usedWords!, target, kind) ? "misused" : "used";
  return verdict?.meaningConveyed === "yes" && saidIn(lines, verdict.meaningWords) ? "idea" : "missed";
}

// Only a correct use counts as good: getting the idea across, a wrong use, or nothing all count as "again".
export const ratingOf = (o: Outcome): "good" | "again" => (o === "used" ? "good" : "again");

// A line split into pieces so the words the learner used can be shown in bold.
export function marked(text: string, target: string): { text: string; on: boolean }[] {
  const out: { text: string; on: boolean }[] = [];
  let at = 0;
  for (const [a, b] of termRanges(text, target)) {
    if (a > at) out.push({ text: text.slice(at, a), on: false });
    out.push({ text: text.slice(a, b), on: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), on: false });
  return out.length ? out : [{ text, on: false }];
}

// The partner lines spoken when the learner says nothing.
export const NUDGES = ["Sorry, I didn't catch that.", "Are you still there?"];

export const headline = (o: Outcome): string =>
  o === "used" ? "You used it" : o === "idea" ? "Right idea, different words" : o === "misused" ? "Used, but it didn't fit here" : "Not this time";

// ---------------------------------------------------------------- hints (they point at the expression without giving it away)
export interface Hint { label: string; text: string }
interface HintCard { selectedText: string; meaningEn: string; exampleSentences: readonly string[]; sourceSentence: string }

const clean = (s: string) => s.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");

// `text` with every place the expression (or a form of it) appears replaced by `mark`.
export function hideTerm(text: string, term: string, mark: string): string {
  let out = "", at = 0;
  for (const [a, b] of termRanges(text, term)) { out += text.slice(at, a) + mark; at = b; }
  return out + text.slice(at);
}

// Up to three hints, from the gentlest to the strongest: the idea, a sentence with a gap, the shape of the answer.
export function buildHints(card: HintCard): Hint[] {
  const t = clean(card.selectedText);
  const out: Hint[] = [];

  const idea = hideTerm(card.meaningEn.trim().replace(/\.$/, ""), t, "…");
  if (idea) out.push({ label: "Idea", text: idea });

  // A sentence that uses the expression, with the expression left blank (a new example first, the saved line otherwise).
  const gap = [...card.exampleSentences, card.sourceSentence]
    .filter((s) => s.trim() && termRanges(s, t).length > 0)
    .map((s) => hideTerm(s.trim(), t, "_____"))[0];
  if (gap) out.push({ label: "Sentence", text: gap });

  const parts = t.split(/\s+/).filter(Boolean);
  const first = t[0] ?? "";
  out.push({ label: "Clue", text: parts.length > 1 ? `${parts.length} words, starting with “${first}”` : `1 word, ${t.length} letters, starting with “${first}”` });
  return out;
}
