## SceneLingo

**capture, learn and practice later, zero interruption.**

SceneLingo turns the movies, shows, and videos non-native English speakers already watch into a personal vocabulary library, without interrupting the viewing. The learner clicks a subtitle that contains something interesting, the browser extension captures that line, and playback carries on untouched. All the learning happens later, in a web app, when the learner has the time and focus for it.
---

### How it works

**1. Capture (during viewing).**
Click any caption line on YouTube. It is saved to your account in the background, even if you are offline for a moment (it is queued and synced when possible). A single small, temporary confirmation appears and then disappears. Nothing else shows on screen, Capturing never pauses, seeks, mutes, or otherwise changes playback.

**2. Learn (in web app).**
Captures collect in a **Capture Inbox** that the learner works through at their own pace. From each captured line they choose what to study: a single word, a multi-word expression, or the whole sentence. SceneLingo then explains it in the context of the scene:
- Classifies it as vocabulary, an idiom, slang, or an expression
- Gives English meaning, synonyms, example sentences, usage
- Save a card to your **Collection**. Cards are grouped by type
- Understand in your own language.

**3. Practise.**
- **Flashcards** and **reverse flashcards** (meaning first).
- **Quiz**
- **Review mistakes** for what you missed most recently.
- **Talk it out:** a spoken conversation. You get a short real-world scene (34 real world scenario), and you speak with an AI partner using your voice. The goal is to use and speak that vocab, phrase or idiom naturally. A quiet three-step hint helps without giving the answer away. Afterwards you get one of four results: you used the expression, you used it but it didn't fit, you got the idea across in other words, or not this time. The AI reads your whole answer and judges whether the expression was used rightly, in English, in that situation. Finding the words alone is never enough, and the AI can never credit words you didn't say. Only a correct use counts as a good answer. Your speech is recognised with the Web Speech API's `SpeechRecognition`, on your device when Chrome's speech pack is installed.
- **Spaced schedule:** correct answers move a card up a ladder (1, 3, 7, 14, 30, 60 days). Misses move it down one step and come back on their day. Each session mixes cards that are ready with new ones.
- **Practice by category** once you have two or more types of card.
- **Progress** shows your total reviewd , accuracy, day streak.

---

## How Firebase AI Logic is used

Firebase AI Logic is the only AI layer in the app. All model calls go through the `firebase/ai` SDK, with **hybrid inference**: Chrome's on-device model first, Gemini in the cloud as the fallback.

| Use | File | What it calls |
|---|---|---|
| Client setup | [`web/src/ai/client.ts`](web/src/ai/client.ts) | `getAI(app, { backend: new GoogleAIBackend() })` |
| English learning card | [`web/src/ai/englishCard.ts`](web/src/ai/englishCard.ts) | `getGenerativeModel(ai, { mode: InferenceMode.PREFER_ON_DEVICE, onDeviceParams, inCloudParams })` with a structured JSON schema |
| Translation | [`web/src/ai/translate.ts`](web/src/ai/translate.ts) | `PREFER_ON_DEVICE` when Chrome's model supports the language on that device, otherwise `ONLY_IN_CLOUD` |
| Spoken conversation and judge | [`web/src/ai/conversation.ts`](web/src/ai/conversation.ts) | Streamed replies and a structured end-of-talk verdict, both hybrid |
| Routing | [`web/src/ai/support.ts`](web/src/ai/support.ts) | `routeFor()` decides on-device or cloud per language |
| Fallback | [`web/src/ai/hybrid.ts`](web/src/ai/hybrid.ts) | `askHybrid()` and `streamHybrid()` |

What this adds on top of the SDK:

- **On-device first.** If Chrome's built-in model is installed, cards and translations are produced on the user's device. Nothing leaves it.
- **A second safety net.** The SDK falls back to the cloud when the local model is unavailable. It does not fall back when the local model *runs and fails* or returns something unusable. `askHybrid()` retries once in the cloud in that case.
- **Structured output.** Every card uses a response schema (Zod-validated afterwards), so the UI never renders broken data.
- **Quality checks in code.** Examples must contain the selected expression (`usesTerm`), synonyms are cleaned, and a failing answer triggers one cloud retry.
- **Honest source badge.** Each result shows **On your device** or **Cloud**, according to what the SDK actually used.
- **App Check** (reCAPTCHA Enterprise) is enforced on AI requests. There are no API keys or secrets in the extension or the web bundle.

Other Firebase services: Authentication (email and password), Cloud Firestore with security rules, App Check, Remote Config, Hosting.

---

## Try it

You need desktop Chrome.

1. **Create an account** at https://scenelingo.web.app.
2. **Install the extension.** In **Profile**, under **Extension**, choose **Download extension** and follow the four steps. You can also download the on-device model from the same page (optional).
3. **Open a YouTube video with captions** and click a subtitle line. A short confirmation appears and the video keeps playing.
4. **Open the app** (click the extension icon). The line is in your **Inbox**. Choose **Explore**, select a word, phrase or sentence, and press **Explain**.
5. Pick your language in **Profile** to translate cards. Save a card, then use **Practice** and  watch your **Progress**.

### On-device AI

On-device results need desktop Chrome with the Prompt API and Gemini Nano available (roughly 22 GB free disk and a GPU with more than 4 GB of video memory, or 16 GB of RAM with 4 or more cores). Enable `chrome://flags/#prompt-api-for-gemini-nano`, then press **Download** in **Profile → On-device model**. Without it, everything still works in the cloud and the badge says **Cloud**.

#### Testing status of the on-device path (please read)

**The real on-device model has not run end to end on the author's computer.** On this machine Chrome's model download never started delivering data, so no card in this project was produced by the real Gemini Nano. The cloud path is tested against the real cloud model. The on-device path is built and tested against a stand-in for Chrome's model.

What was seen (Linux, Chrome 158, 21 Nov 2026):

- Chrome's own page reported the device as capable (5207 MiB video memory, about 298 GB free disk).
- `LanguageModel.availability()` stayed at `"downloading"` for over 30 minutes. `create({ monitor })` never settled and emitted no progress.
- `chrome://on-device-internals` showed the model assets at "Foreground Installing, 0%, Error: None", and the model folders stayed at 0 bytes.
- Meanwhile the app behaved correctly: the Profile card said Chrome was downloading in the background, and every card was served by the cloud and labelled **Cloud**.

This points at Chrome's model delivery for this client, not at the app. It could not be confirmed from the outside, because Chrome reports no reason.

**What was tested instead:** unit tests and a browser journey against a stand-in `LanguageModel`, covering the Download flow and its states, lazy model loading, per-language routing, the cloud retry when the local model crashes or returns an unusable answer, and the source badge. See `web/test/device.test.ts` and `extension/e2e/device-e2e.mjs`.

---

## How it fits together

```
YouTube tab ──click──▶ extension (content script ▶ service worker)
                          │  queues each capture locally, then creates it in Firestore (REST)
                          ▼
                     Cloud Firestore ◀── web app (React) ── Firebase AI Logic
                                              │                (hybrid English, per-language translation, conversation)
                          session hand-off ◀──┘  Firebase Auth · App Check · Remote Config · Hosting
```

- **Extension** (`extension/`): plain JavaScript, Manifest V3. It shows nothing while you watch except a brief toast. It has no sign-in screen and no Firebase SDK: the web app hands it the signed-in session, and it syncs captures to Firestore in the background. A capture is deleted locally only after Firestore confirms it.
- **Web app** (`web/`): React, TypeScript, Tailwind, shadcn/ui, React Router, Zod. Inbox, Explore, Collection, Practice, Progress, Profile.
- **Rules** (`firestore.rules`): a signed-in user can read and write only their own documents, and every capture the extension writes is validated.

More detail: [`docs/requirements.md`](docs/requirements.md)

---

## Run it yourself

You need Node 22+, the Firebase CLI, and a Firebase project with: Email/Password sign-in, Cloud Firestore, Firebase AI Logic (Gemini Developer API), App Check with a reCAPTCHA Enterprise key, Remote Config, and Hosting.

1. Create `.env.local` in the repo root (public identifiers, not secrets):
   ```
   VITE_FIREBASE_API_KEY=...
   VITE_FIREBASE_PROJECT_ID=...
   VITE_FIREBASE_APP_ID=...
   VITE_RECAPTCHA_SITE_KEY=...
   ```
   For local development only, put `VITE_APPCHECK_DEBUG_TOKEN=...` in `.env.development.local` and register that token in the Firebase console. Never commit it.
2. Set `.firebaserc` to your project, then deploy rules and configuration:
   ```
   firebase deploy --only firestore:rules,remoteconfig
   ```
3. Extension (build first, the web build copies its zip into the site):
   ```
   cd extension && npm install
   npm run build:dev    # development build in extension/dist (also trusts http://localhost:5173)
   npm run package      # production build in extension/dist-prod, zipped to release/
   ```
4. Web app:
   ```
   cd web && npm install
   npm run dev          # http://localhost:5173
   npm run build        # type-checks, then builds
   firebase deploy --only hosting
   ```

The extension trusts exactly one website origin: the Hosting site named in `firebase.json` (`https://<site>.web.app`). To use another domain, set `SCENELINGO_WEB_ORIGIN` in `.env.local` before building. The extension ID is fixed by the public key in `extension/key/`, so the web app can always find it. The matching private key is not in this repository.

The reCAPTCHA key, the Firebase App Check registration, and `VITE_RECAPTCHA_SITE_KEY` must all be the same key, and the key must allow your Hosting domain.

## Tests

```
cd extension && npm test        # unit tests: queue, sync, validation, session
cd web && npm test              # unit tests: selection, scheduling, quiz, AI validation, routing, conversation
cd web && LIVE=1 npm test       # also calls the real cloud model (needs .env files)
```

The browser tests in `extension/e2e/` drive real Chromium and need `npm i` plus a Playwright Chromium install.

## License

[MIT](LICENSE)
