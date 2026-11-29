// The logic of a spoken conversation, kept apart from the screen so it can be tested.
import { termRanges, usesTerm } from "./usesTerm";

export interface Line { who: "partner" | "learner"; text: string }

export const MAX_TURNS = 1;      // how many times the learner speaks: one answer to the opening line, then the partner closes
export const MAX_SILENCES = 2;   // quiet turns in a row before the conversation ends

export const learnerLines = (lines: readonly Line[]): string[] => lines.filter((l) => l.who === "learner").map((l) => l.text);

export function transcript(lines: readonly Line[], partnerName: string): string {
  return lines.map((l) => `${l.who === "partner" ? partnerName : "Learner"}: ${l.text}`).join("\n");
}

export type Outcome = "used" | "similar" | "missed" | "unchecked";

// What the judge decided. Nothing else is taken from it for the result.
export interface Judgement { result: "used" | "similar" | "not_used" }

// The model reads the whole answer and decides: used, said another way, or not used. One rule stays in code:
// the model cannot credit "used" for words that were never said, so "used" without the expression in the learner's own
// lines becomes "similar". Without a verdict nothing is credited at all ("unchecked"), and nothing is recorded.
export function outcomeOf(lines: readonly Line[], target: string, kind: string, verdict: Judgement | null): Outcome {
  if (!verdict) return "unchecked";
  if (verdict.result === "used") return learnerLines(lines).some((t) => usesTerm(t, target, kind)) ? "used" : "similar";
  return verdict.result === "similar" ? "similar" : "missed";
}

// Only using the saved expression counts as good: saying it another way, or not using it, count as "again".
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
  o === "used" ? "You used it" : o === "similar" ? "You said it another way" : o === "unchecked" ? "We couldn't check this one" : "Not this time";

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
