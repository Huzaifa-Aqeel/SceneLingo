// The browser's own speech features: listening (Web Speech recognition, on the device when the language pack
// is installed) and speaking (speech synthesis). Both are free. Nothing here is specific to SceneLingo.

// ---------------------------------------------------------------- types (the DOM lib has no Web Speech types)
interface Alt { transcript: string }
interface ResultLike { isFinal: boolean; 0: Alt }
interface RecEvent { resultIndex: number; results: ArrayLike<ResultLike> }
export interface RecognitionLike {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  processLocally?: boolean; phrases?: unknown[];
  onresult: ((e: RecEvent) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecCtor = { new (): RecognitionLike; available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string> };
interface Env {
  SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor;
  SpeechRecognitionPhrase?: new (phrase: string, boost: number) => unknown;
  speechSynthesis?: SynthLike; SpeechSynthesisUtterance?: new (text: string) => UtteranceLike;
}
export interface VoiceLike { name: string; lang: string; localService: boolean }
interface UtteranceLike { text: string; lang: string; rate: number; voice: VoiceLike | null; onend: (() => void) | null; onerror: (() => void) | null }
interface SynthLike { speak(u: UtteranceLike): void; cancel(): void; getVoices(): VoiceLike[]; onvoiceschanged?: (() => void) | null }

const env = (): Env => globalThis as unknown as Env;
const recCtor = (): RecCtor | undefined => env().SpeechRecognition ?? env().webkitSpeechRecognition;

// Talking needs both directions. Without them the feature is simply not offered.
export const speechSupported = (): boolean => !!recCtor() && !!env().speechSynthesis && !!env().SpeechSynthesisUtterance;

// ---------------------------------------------------------------- listening
export type Heard =
  | { kind: "speech"; text: string }
  | { kind: "silence" }
  | { kind: "denied" }
  | { kind: "error"; message: string };

export const QUIET_LIMIT_MS = 30_000;  // how long to wait for words before ending the turn by itself
const RESTART_AFTER_MS = 60;           // a short breath before a stopped recogniser is started again
const QUICK_END_MS = 400;              // a session that ends sooner than this after starting did not really run
const MAX_QUICK_ENDS = 5;              // this many in a row and the browser is not going to cooperate
const STOP_GRACE_MS = 1500;            // after asking the recogniser to stop, wait this long for its last words

export interface ListenOptions {
  phrases?: string[];            // words to favour, for example the phrase being practised
  quietMs?: number;              // how long without any words before the turn ends by itself
  onInterim?: (text: string) => void;
}

export interface Listener {
  done: Promise<Heard>;
  finish: () => void;            // the learner says they are done: what was heard so far is the result
  cancel: () => void;            // drop everything
}

const joinText = (...parts: string[]): string => parts.map((x) => x.trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");

// One turn. The recogniser listens until `finish()` is called (the learner taps "done"). A pause does not end it,
// and when the browser stops a session by itself the next one starts straight away and the words already heard are
// kept. Only if no new words arrive for `quietMs` does the turn end by itself, with whatever was heard.
export function listenOnce(opts: ListenOptions = {}): Listener {
  const Ctor = recCtor();
  const quietMs = opts.quietMs ?? QUIET_LIMIT_MS;
  let rec: RecognitionLike | null = null;
  let settled = false;
  let stopping = false;          // finish() was called: the next end of a session is the end of the turn
  let saved = "";                // the words of sessions that have ended
  let current = "";              // the words of the session that is running (final and not yet final)
  let quickEnds = 0;
  let startedAt = 0;
  let local = false;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let settle: (h: Heard) => void = () => {};
  const done = new Promise<Heard>((resolve) => { settle = resolve; });
  const heardSoFar = () => joinText(saved, current);
  const clearTimers = () => { clearTimeout(quietTimer); clearTimeout(graceTimer); clearTimeout(restartTimer); };

  const end = (h?: Heard) => {
    if (settled) return;
    settled = true; clearTimers();
    try { rec?.abort(); } catch { /* nothing to stop */ }
    const text = heardSoFar();
    settle(h ?? (text ? { kind: "speech", text } : { kind: "silence" }));
  };
  const armQuiet = () => { clearTimeout(quietTimer); quietTimer = setTimeout(() => finish(), quietMs); };
  // Ask the running session to stop (so the browser can finish the words it is still working on), then end.
  function finish() {
    if (settled || stopping) return;
    stopping = true; clearTimeout(quietTimer); clearTimeout(restartTimer);
    if (!rec) return end();
    try { rec.stop(); } catch { return end(); }
    graceTimer = setTimeout(() => end(), STOP_GRACE_MS);
  }

  function begin() {
    if (settled || stopping || !Ctor) return;
    const r = new Ctor();
    rec = r;
    r.lang = "en-US";
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    if (local) r.processLocally = true;
    const Phrase = env().SpeechRecognitionPhrase;
    if (Phrase && opts.phrases?.length) {
      try { r.phrases = opts.phrases.map((p) => new Phrase(p, 5)); } catch { /* biasing is optional */ }
    }
    current = "";
    r.onresult = (e) => {
      if (rec !== r) return;
      let finals = "", interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const x = e.results[i]!;
        if (x.isFinal) finals += ` ${x[0].transcript}`; else interim += ` ${x[0].transcript}`;
      }
      const before = heardSoFar();
      current = joinText(finals, interim);
      const now = heardSoFar();
      if (now) opts.onInterim?.(now);
      if (now !== before && !stopping) armQuiet(); // new words: the quiet period starts again
    };
    r.onerror = (e) => {
      if (rec !== r) return;
      // Any other error (no speech heard, a network hiccup) ends the session; unless the learner is done, a new one starts.
      if (e.error === "not-allowed" || e.error === "service-not-allowed") end({ kind: "denied" });
    };
    r.onend = () => {
      if (rec !== r || settled) return;
      saved = joinText(saved, current); current = ""; // keep what this session heard, including words not yet final
      if (stopping) return end();
      quickEnds = Date.now() - startedAt < QUICK_END_MS ? quickEnds + 1 : 0;
      if (quickEnds >= MAX_QUICK_ENDS) return end(saved ? undefined : { kind: "error", message: "the microphone keeps stopping" });
      restartTimer = setTimeout(begin, RESTART_AFTER_MS);
    };
    try { startedAt = Date.now(); r.start(); } catch (err) {
      if (!saved && !current) return end({ kind: "error", message: String((err as Error)?.message ?? err) });
      return end(); // it cannot be restarted: keep what was heard
    }
  }

  (async () => {
    if (!Ctor) return end({ kind: "error", message: "unsupported" });
    try {
      // Use the installed on-device pack when there is one (private and offline); otherwise the browser's default.
      if (Ctor.available && (await Ctor.available({ langs: ["en-US"], processLocally: true })) === "available") local = true;
    } catch { /* default recogniser */ }
    if (settled) return; // cancelled while checking
    armQuiet();
    begin();
  })();

  return {
    done,
    finish,
    cancel: () => { if (settled) return; settled = true; clearTimers(); try { rec?.abort(); } catch { /* nothing to stop */ } settle({ kind: "silence" }); },
  };
}

// ---------------------------------------------------------------- speaking
// Prefer a voice that runs on this device; otherwise any English voice (some are online voices).
export function pickVoice(voices: readonly VoiceLike[]): VoiceLike | null {
  const en = voices.filter((v) => /^en[-_]/i.test(v.lang) || v.lang.toLowerCase() === "en");
  return en.find((v) => v.localService && /^en[-_]US/i.test(v.lang)) ?? en.find((v) => v.localService) ?? en.find((v) => /^en[-_]US/i.test(v.lang)) ?? en[0] ?? null;
}

// Splits streamed text into whole sentences as they complete, so speech can start before the reply is finished.
export function takeSentences(buffer: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let start = 0;
  const re = /[.!?…]+["')\]]?\s+/g; // a sentence is complete once whitespace follows its end
  for (let m = re.exec(buffer); m; m = re.exec(buffer)) {
    const end = m.index + m[0].length;
    const piece = buffer.slice(start, end).trim();
    if (/\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc)\.$/i.test(piece)) continue; // "Dr." is not the end of a sentence
    sentences.push(piece);
    start = end;
  }
  return { sentences, rest: buffer.slice(start) };
}

let keepAlive: UtteranceLike[] = []; // Chrome can drop a speaking utterance that nothing references

export function speak(text: string, opts: { rate?: number } = {}): Promise<void> {
  const synth = env().speechSynthesis, Utter = env().SpeechSynthesisUtterance;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!synth || !Utter || !clean) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const u = new Utter(clean);
    u.lang = "en-US";
    u.rate = opts.rate ?? 0.95;
    u.voice = pickVoice(synth.getVoices());
    keepAlive.push(u);
    // Some online voices never report the end of long text: do not wait forever.
    const guard = setTimeout(end, 4000 + clean.length * 90);
    function end() { clearTimeout(guard); keepAlive = keepAlive.filter((x) => x !== u); resolve(); }
    u.onend = end;
    u.onerror = end;
    synth.speak(u);
  });
}

export const stopSpeaking = (): void => { try { env().speechSynthesis?.cancel(); } catch { /* nothing playing */ } };

// Speaks sentences one after another as they arrive, without gaps or overlap.
export function createSpeaker(opts: { rate?: number } = {}) {
  let chain: Promise<void> = Promise.resolve();
  let buffer = "";
  let stopped = false;
  const enqueue = (s: string) => { chain = chain.then(() => (stopped ? undefined : speak(s, opts))); };
  return {
    push(chunk: string) {
      buffer += chunk;
      const { sentences, rest } = takeSentences(buffer);
      buffer = rest;
      sentences.forEach(enqueue);
    },
    // Speak whatever is left, and resolve when everything has been said.
    async finish() { if (buffer.trim()) enqueue(buffer.trim()); buffer = ""; await chain; },
    stop() { stopped = true; buffer = ""; stopSpeaking(); },
  };
}
