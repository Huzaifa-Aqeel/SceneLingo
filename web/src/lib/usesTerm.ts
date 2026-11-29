// Does an example sentence actually use the word or phrase being taught? A card that teaches "groggy" with
// examples about "sleepy" and "drowsy" teaches nothing, so examples that avoid the term are rejected.
// Normal endings are accepted (groggy / groggier, stop / stopped, carry / carries), and so are changed
// pronouns ("help me, help you" / "help us, help them").

const SUFFIXES = ["", "s", "es", "ed", "d", "ing", "ings", "ly", "ily", "er", "ers", "est", "ier", "iest", "ies", "ied", "y", "ness", "iness"];

// Words that change with the speaker or add little: they never decide whether a phrase was used.
const FLEX = new Set(
  ("a an the of to in on at for with and or but as is are was were be been am do does did my your his her its our their me you him us them i we he she they it " +
    "myself yourself himself herself itself ourselves yourselves themselves one ones someone something somebody anyone anything that this these those not no's")
    .split(" ")
);

const WORD = /[\p{L}]+(?:['’][\p{L}]+)?/gu;
const words = (s: string): string[] => (String(s ?? "").normalize("NFKC").toLowerCase().replace(/’/g, "'").match(WORD) ?? []);

// Irregular verbs: the forms that endings can't produce ("told" for tell). Each form maps back to its base.
const IRREGULAR: Record<string, string[]> = {
  tell: ["told"], get: ["got", "gotten"], take: ["took", "taken"], give: ["gave", "given"], make: ["made"], go: ["went", "gone"],
  see: ["saw", "seen"], come: ["came"], say: ["said"], think: ["thought"], bring: ["brought"], catch: ["caught"], keep: ["kept"],
  leave: ["left"], lose: ["lost"], break: ["broke", "broken"], speak: ["spoke", "spoken"], run: ["ran"], know: ["knew", "known"],
  feel: ["felt"], hold: ["held"], find: ["found"], hear: ["heard"], mean: ["meant"], pay: ["paid"], sell: ["sold"], send: ["sent"],
  stand: ["stood"], understand: ["understood"], win: ["won"], write: ["wrote", "written"], draw: ["drew", "drawn"], fall: ["fell", "fallen"],
  buy: ["bought"], teach: ["taught"], build: ["built"], begin: ["began", "begun"], drive: ["drove", "driven"], eat: ["ate", "eaten"],
  forget: ["forgot", "forgotten"], grow: ["grew", "grown"], hide: ["hid", "hidden"], lead: ["led"], meet: ["met"], rise: ["rose", "risen"],
  shake: ["shook", "shaken"], sit: ["sat"], sleep: ["slept"], spend: ["spent"], steal: ["stole", "stolen"], swim: ["swam", "swum"],
  throw: ["threw", "thrown"], wake: ["woke", "woken"], wear: ["wore", "worn"], put: ["put"], let: ["let"], cut: ["cut"], hit: ["hit"],
  lay: ["laid"], lend: ["lent"], ride: ["rode", "ridden"], ring: ["rang", "rung"], sing: ["sang", "sung"], sink: ["sank", "sunk"],
  strike: ["struck"], swear: ["swore", "sworn"], tear: ["tore", "torn"], bite: ["bit", "bitten"], blow: ["blew", "blown"], choose: ["chose", "chosen"],
  deal: ["dealt"], dig: ["dug"], fly: ["flew", "flown"], freeze: ["froze", "frozen"], hang: ["hung"], hurt: ["hurt"], light: ["lit"],
  fight: ["fought"], seek: ["sought"], shoot: ["shot"], shut: ["shut"], slide: ["slid"], stick: ["stuck"], sweep: ["swept"], weep: ["wept"],
};
const BASE = new Map<string, string>();
for (const [base, forms] of Object.entries(IRREGULAR)) for (const f of forms) BASE.set(f, base);

// The forms a word's stem can take: "stop" -> stop, stopp; "carry" -> carry, carr; "wake" -> wake, wak; "tells" -> tells, tell.
function stems(w: string): string[] {
  const s = new Set([w]);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) { // a third-person or plural form: tells, watches, carries
    s.add(w.slice(0, -1));
    if (w.endsWith("es")) s.add(w.slice(0, -2));
    if (w.endsWith("ies")) s.add(`${w.slice(0, -3)}y`);
  }
  for (const x of [...s]) {
    if (/[ey]$/.test(x) && x.length > 3) s.add(x.slice(0, -1));
    if (/[^aeiou]$/.test(x) && x.length >= 3) s.add(x + x.slice(-1));
  }
  return [...s];
}

const endsLike = (token: string, word: string) => stems(word).some((st) => SUFFIXES.some((suf) => token === st + suf));

export function formOf(token: string, word: string): boolean {
  if (token === word) return true;
  const t = BASE.get(token) ?? token, w = BASE.get(word) ?? word; // "told" and "tell" are the same word
  if (t === w || endsLike(token, word) || endsLike(t, w)) return true;
  const wb = bases(word);
  for (const b of bases(token)) if (wb.has(b)) return true; // "got" and "getting" both come from "get"
  return false;
}

// Base forms a word may come from, so "getting", "got" and "gets" all meet at "get".
function bases(x: string): Set<string> {
  const out = new Set<string>([x]);
  const add = (y: string) => { if (y.length >= 3) { out.add(y); const b = BASE.get(y); if (b) out.add(b); } };
  const irregular = BASE.get(x); if (irregular) out.add(irregular);
  if (x.length >= 5 && x.endsWith("ing")) { const st = x.slice(0, -3); add(st); add(`${st}e`); if (/([^aeiou])\1$/.test(st)) add(st.slice(0, -1)); }
  if (x.length >= 5 && x.endsWith("ied")) add(`${x.slice(0, -3)}y`);
  else if (x.length >= 4 && x.endsWith("ed")) { const st = x.slice(0, -2); add(st); add(x.slice(0, -1)); if (/([^aeiou])\1$/.test(st)) add(st.slice(0, -1)); }
  if (x.length >= 4 && x.endsWith("ies")) add(`${x.slice(0, -3)}y`);
  else if (x.length >= 4 && x.endsWith("es")) { add(x.slice(0, -2)); add(x.slice(0, -1)); }
  else if (x.length >= 4 && x.endsWith("s") && !x.endsWith("ss")) add(x.slice(0, -1));
  return out;
}

// The expression is a unit. It is present when its content words (the words left after small ones such as "your",
// "my", "the", "of" are set aside) all appear close together, in any order, with any small or inserted words between
// ("way outside of my wheelhouse"). From three content words up, one may be missing: speech recognition drops words.
// A single word of a longer expression elsewhere in the sentence ("I live outside the city") is not the expression.
const EXTRA_WORDS = 3;

interface Tok { a: number; b: number; low: string }
const normTok = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/’/g, "'");
const tokenize = (src: string): Tok[] => [...src.matchAll(WORD)].map((m) => ({ a: m.index!, b: m.index! + m[0].length, low: normTok(m[0]) }));
const contentWords = (term: string): string[] => words(term).filter((w) => !FLEX.has(w));

// Speech recognition sometimes splits a word ("wheel house"): two neighbours that together make a term word become one.
function joinSplits(toks: Tok[], content: string[]): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!, n = toks[i + 1];
    const alone = (x: Tok) => content.some((w) => formOf(x.low, w));
    if (n && !alone(t) && !alone(n) && content.some((w) => formOf(t.low + n.low, w))) { out.push({ a: t.a, b: n.b, low: t.low + n.low }); i++; }
    else out.push(t);
  }
  return out;
}

// Token ranges [first, last] where the expression appears.
function spansOf(toks: Tok[], content: string[]): [number, number][] {
  const need = content.length <= 2 ? content.length : content.length - 1;
  const win = content.length + EXTRA_WORDS;
  const out: [number, number][] = [];
  let s = 0;
  while (s < toks.length) {
    if (!content.some((w) => formOf(toks[s]!.low, w))) { s++; continue; }
    const taken = new Set<number>();
    let last = s;
    for (const w of content) {
      for (let j = s; j < Math.min(toks.length, s + win); j++) {
        if (!taken.has(j) && formOf(toks[j]!.low, w)) { taken.add(j); last = Math.max(last, j); break; }
      }
    }
    if (taken.size >= need) { out.push([s, last]); s = last + 1; } else s++;
  }
  return out;
}

// kind "sentence": the whole line is the selection and examples can't reuse it, so nothing is required.
export function usesTerm(example: string, term: string, kind?: string): boolean {
  if (kind === "sentence") return true;
  const content = contentWords(term);
  if (content.length === 0) return true; // nothing checkable (for example "you and I")
  return spansOf(joinSplits(tokenize(String(example ?? "")), content), content).length > 0;
}

// Character ranges in `text` where the expression appears, for highlighting what the learner said and for blanking it in hints.
export function termRanges(text: string, term: string): [number, number][] {
  const content = contentWords(term);
  if (content.length === 0) return [];
  const toks = joinSplits(tokenize(String(text ?? "")), content);
  return spansOf(toks, content).map(([a, b]) => [toks[a]!.a, toks[b]!.b] as [number, number]);
}
