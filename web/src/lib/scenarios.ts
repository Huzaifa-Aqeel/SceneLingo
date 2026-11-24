// Real-world situations for the "Talk it out" conversation. The code picks the setting, so conversations stay
// varied and never repeat the scene a card came from; the model only fills in the details.

export type Tone = "casual" | "neutral" | "formal";
export interface Seed { key: string; setting: string; tone: Tone }

export const SEEDS: readonly Seed[] = [
  // work
  { key: "job-interview", setting: "a job interview with a hiring manager", tone: "formal" },
  { key: "performance-review", setting: "a yearly review with your manager", tone: "formal" },
  { key: "client-call", setting: "a phone call with a client about a delayed project", tone: "formal" },
  { key: "standup", setting: "a quick team meeting where a teammate is behind on their work", tone: "neutral" },
  { key: "shift-cover", setting: "asking a colleague to cover your shift", tone: "neutral" },
  { key: "coffee-machine", setting: "a chat with a coworker at the office coffee machine", tone: "casual" },
  { key: "team-lunch", setting: "lunch with your teammates after a stressful week", tone: "casual" },
  // service
  { key: "restaurant-mixup", setting: "a restaurant where your order came out wrong", tone: "neutral" },
  { key: "hotel-desk", setting: "the front desk of a hotel when your room is not ready", tone: "neutral" },
  { key: "faulty-item", setting: "a shop where you are returning a broken item", tone: "neutral" },
  { key: "phone-support", setting: "a call to your internet company about a problem", tone: "neutral" },
  { key: "airport", setting: "an airport desk after your flight was cancelled", tone: "neutral" },
  { key: "hair-salon", setting: "a hair salon where you want something different this time", tone: "casual" },
  { key: "rideshare", setting: "the back seat of a taxi, talking with the driver", tone: "casual" },
  // health
  { key: "doctor", setting: "a doctor's appointment about feeling worn out", tone: "neutral" },
  { key: "pharmacy", setting: "a pharmacy counter, asking about a medicine", tone: "neutral" },
  // home
  { key: "roommate", setting: "your kitchen, talking with a roommate about chores", tone: "casual" },
  { key: "landlord", setting: "a call with your landlord about a repair", tone: "neutral" },
  { key: "neighbour-noise", setting: "your front door, talking with a neighbour about noise", tone: "neutral" },
  { key: "family-dinner", setting: "a family dinner where your parent asks about your plans", tone: "casual" },
  { key: "sibling-party", setting: "planning a surprise birthday party with your sibling", tone: "casual" },
  // social
  { key: "weekend-trip", setting: "a group chat voice call planning a weekend trip with friends", tone: "casual" },
  { key: "meet-parents", setting: "meeting your partner's parents for the first time", tone: "neutral" },
  { key: "party", setting: "a house party where you only know the host", tone: "casual" },
  { key: "old-friend", setting: "a coffee with an old friend you have not seen in years", tone: "casual" },
  { key: "after-match", setting: "the changing room after a close football match", tone: "casual" },
  // study
  { key: "group-project", setting: "a group project meeting where one person has not done their part", tone: "neutral" },
  { key: "office-hours", setting: "a professor's office hours about a bad grade", tone: "formal" },
  { key: "study-group", setting: "a study group the night before an exam", tone: "casual" },
  // travel and community
  { key: "tourist", setting: "a street in a new city where you are lost", tone: "neutral" },
  { key: "hostel", setting: "a hostel common room, meeting other travellers", tone: "casual" },
  { key: "train-delay", setting: "a train platform during a long delay, talking with a stranger", tone: "casual" },
  { key: "volunteering", setting: "a volunteer day where the coordinator is short of people", tone: "neutral" },
  { key: "gym", setting: "a gym, talking with a trainer about your goals", tone: "casual" },
];

export const RECENT_KEY = "sceneLingo.talk.recent";   // the last settings used, for any card
export const BY_CARD_KEY = "sceneLingo.talk.byCard";  // the last settings used for each card
export const KEEP_ALL = 4;       // settings left out because any conversation used them lately
export const KEEP_PER_CARD = 3;  // settings left out because this card's conversations used them lately
const MIN_MENU = 8;

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}

// Every setting that suits the card, minus the ones used lately, in random order. The model chooses the best fit
// from the whole menu, so fit stays high, and because the favourite drops out once it has been used, scenes rotate.
// Slang is only offered casual settings.
export function menuFor(category: string, recentAll: readonly string[] = [], recentForCard: readonly string[] = [], rng: () => number = Math.random): Seed[] {
  const tones: Tone[] = category === "slang" ? ["casual"] : ["casual", "neutral", "formal"];
  const fits = SEEDS.filter((s) => tones.includes(s.tone));
  const skip = new Set([...recentAll.slice(0, KEEP_ALL), ...recentForCard.slice(0, KEEP_PER_CARD)]);
  let menu = fits.filter((s) => !skip.has(s.key));
  if (menu.length < MIN_MENU) menu = fits.filter((s) => !recentForCard.slice(0, 1).includes(s.key)); // never the one just used for this card
  return shuffled(menu, rng);
}

const read = <T,>(key: string, fallback: T): T => { try { const v = JSON.parse(localStorage.getItem(key) ?? "null"); return v ?? fallback; } catch { return fallback; } };
export const readRecent = (): string[] => { const v = read<unknown>(RECENT_KEY, []); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; };
export const readForCard = (cardId: string): string[] => { const v = read<Record<string, unknown>>(BY_CARD_KEY, {})[cardId]; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; };

export function rememberSeed(key: string, cardId: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...readRecent().filter((k) => k !== key)].slice(0, 12)));
    const all = read<Record<string, string[]>>(BY_CARD_KEY, {});
    all[cardId] = [key, ...readForCard(cardId).filter((k) => k !== key)].slice(0, 6);
    const keep = Object.entries(all).slice(-60); // do not let this grow without end
    localStorage.setItem(BY_CARD_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch { /* a scene may repeat sooner, which is harmless */ }
}
