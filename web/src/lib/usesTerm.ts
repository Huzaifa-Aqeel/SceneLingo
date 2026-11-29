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
  return t === w || endsLike(token, word) || endsLike(t, w);
}

// kind "sentence": the whole line is the selection and examples can't reuse it, so nothing is required.
export function usesTerm(example: string, term: string, kind?: string): boolean {
  if (kind === "sentence") return true;
  const content = words(term).filter((w) => !FLEX.has(w));
  if (content.length === 0) return true; // nothing checkable (for example "you and I")
  const tokens = words(example);
  const matched = content.filter((w) => tokens.some((t) => formOf(t, w))).length;
  return matched >= Math.ceil(content.length / 2); // an idiom's irregular verb ("got" for "get") may not match, its other words must
}

// Character ranges in `text` that match the term, for highlighting what the learner said. Matching words that are
// separated only by small words ("break the ice", "help me, help you") are joined into one range.
export function termRanges(text: string, term: string): [number, number][] {
  const content = words(term).filter((w) => !FLEX.has(w));
  const src = String(text ?? "");
  const toks = [...src.matchAll(WORD)].map((m) => {
    const low = m[0].normalize("NFKC").toLowerCase().replace(/’/g, "'");
    return { a: m.index!, b: m.index! + m[0].length, low, hit: content.some((w) => formOf(low, w)) };
  });
  const out: [number, number][] = [];
  let i = 0;
  while (i < toks.length) {
    if (!toks[i]!.hit) { i++; continue; }
    let end = i, j = i + 1;
    while (j < toks.length && j - end <= 3) { // at most three small words in between
      if (toks[j]!.hit) { end = j; j++; continue; }
      if (!FLEX.has(toks[j]!.low)) break;
      j++;
    }
    out.push([toks[i]!.a, toks[end]!.b]);
    i = end + 1;
  }
  return out;
}
