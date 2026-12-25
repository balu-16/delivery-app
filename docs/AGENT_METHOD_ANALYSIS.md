> **Superseded (2026-12-25).** This document predates the audit and fix pass in the root `plan.md`. The current agent design, decisions and status live there; treat this file as history only.

# Agent method analysis — scripted flows vs snapshot loop vs screenshot/vision

Date: 2026-12-18. Question: how should the in-app agent "see" the screen and act?
Evidence: codebase inspection (features branch), Meta Ember 1.1 official docs,
GUI-agent literature, and a **live probe** against the configured Ember endpoint
with a real DairyDirect screenshot (login screen, 540×1199 JPEG, 64 KB).

## 1. What the current shipped version does (baseline, rejected by owner)

- Server computes the answer (product choice) and returns a **card**.
- App plays a **pre-written script**: navigate to /products → type card's product
  name → submit → highlight registered tile → visual tap → API add.
- The agent never observes the screen during execution. Any state drift
  (slow load, tile not mounted, dialog present) fails silently to a background
  API call. Owner's on-device test exposed exactly this: only the old
  speech-to-speech card box was visible; no dot-driven navigation happened.
- Code facts: target registry exists (`store/agentUiStore.ts`, a live
  `Map<string, AgentTarget>`), 28 registration sites in 5 files
  (Catalog, AddressPanel, support, cart, my-dairy). **No tab targets, no
  element labels/kinds.** No screen-capture dependency in `package.json`.

## 2. Ember 1.1 capability probe (live, this VM, configured key/endpoint)

| Call | Result | Latency | Tokens |
|---|---|---|---|
| Text only ("reply OK", max 60 tok) | HTTP 200, answer truncated by reasoning budget | 1.49 s | 15 in / 60 reasoning |
| Vision decide (screenshot + "one next action, JSON") | HTTP 200, **correct**: `{"action":"tap","target":"Email address"}` | 2.79 s | 859 in / 319 out |
| Vision grounding (screenshot, "center of Sign-in button & Email field, 0–1000") | HTTP 200, **sane**: sign-in `{x:500,y:417}`, email `{x:500,y:239}` | 6.86 s | 879 in / 1651 out (1620 reasoning) |

Findings:
- **Vision works** through the existing OpenAI-compatible endpoint
  (`initChatModel` + `META_BASE_URL`), no new provider needed. LangChain
  `HumanMessage` with `image_url` content parts is the integration path.
- **Latency is reasoning-bound, not image-bound.** A 540px screenshot costs
  ~800 input tokens (≈ $0.00006 at $0.07/Mtok input) but the model's internal
  reasoning dominates wall-clock (1.6k reasoning tokens → ~7 s). Short-action
  prompts measured 2.8 s/step. Per-step budget is controllable via prompt
  shape and output-token caps; it will not be "instant" like a local script.
- Official positioning matches the use: Ember 1.1 is Meta's smallest/cheapest
  multimodal model "built for high-volume added sub-agent tasks… processing
  large collections of images" with "improved agentic task completion" and
  image understanding (dev.meta.ai/docs/muse-ember). Input $0.07/Mtok,
  output $0.35/Mtok, 1M context — a 10-step task costs well under $0.01.

## 3. What the research says (GUI agents)

- General MLLMs are weak at precise GUI coordinate grounding; specialized
  locators (UGround, Aria-UI, Ponder&Press) exist because raw coordinate
  prediction from pixels errors often, especially dense mobile grids
  (ScreenSpot line of work; +20–22% absolute grounding gains over general
  models). Our n=1 probe grounded two large, isolated elements correctly;
  dense product tiles are the risky case.
- SOTA agents (M3A and successors) typically feed **screenshot + structured
  tree (a11y/HTML)** together: vision for layout/context, tree for exact
  element identity/position. Text trees can be token-heavy (HTML up to ~10×
  screenshot tokens in one study), but our registry snapshot is tiny
  (tens of elements, one line each).
- Interpreter+locator stacks report ~1.2 s + ~0.8 s per step on datacenter
  GPUs; a hosted general model round-trip compares reasonably but adds
  network variance (phone → server → Meta API).

## 4. Options scored against this codebase

| Criterion | A. Scripted flows (current) | B. Snapshot loop (structured screen → model → action by element ID) | C. Vision loop (screenshot → model → coordinates) | D. Hybrid B+C |
|---|---|---|---|---|
| Sees real screen | No | Yes (registered elements, exact rects) | Yes (pixels) | Yes, both |
| Goes to Products tab, searches, taps correct tile | Scripted; breaks silently on drift | Yes; taps by ID to measured rect — cannot misclick coordinates | Yes; coordinate misclick risk on dense grids | Yes; ID actions + visual verification |
| Handles unregistered/novel UI | No | No (invisible until registered) | Sees it, but can't truly press it in RN without a handler | Sees it; registration backlog visible in logs |
| Latency / step | ~0 (local) | ~1.5–3 s (model call, small prompt) | ~3–7 s (image + reasoning) | ~3 s (one call, both inputs) |
| Cost / task | ~0 | < $0.005 | < $0.01 | < $0.01 |
| Privacy | Perfect | Element labels/rects only | Full screenshots leave device (names, phone, addresses visible) | Same as C when screenshot attached |
| New native deps | None | None | react-native-view-shot (+prebuild, APK rebuild) | Needed for C half |
| Failure visibility | Silent fallback hides failure | Each step logged; model can re-plan | Same, plus grounding errors | Best: model can detect "tile in photo ≠ snapshot" |
| Implementation risk | — | Medium (registry metadata + tabs + endpoint + loop) | Medium-high (grounding QA burden) | Medium (phased) |

Key structural fact: in React Native there is no safe way to synthesize a
real touch at raw pixels for arbitrary views; a tap must invoke a registered
element's handler. So even a pure-vision agent needs the registry to *act* —
vision can only *decide*. That makes the hybrid the honest end-state:
**snapshot decides identity, screenshot informs judgment.**

## 5. Recommendation: D, phased

**Phase 1 (no native dep, fixes the owner's core complaint fastest):**
snapshot loop end-to-end.
- Server: `POST /agent/screen-step` (customer-auth) reusing
  `createAssistantModel`; system prompt = app map (routes/tabs/elements,
  rules: one JSON action per step, never confirm sensitive actions,
  ask-user when info missing); output schema
  `{action: tap|type|navigate|scroll|ask|done, targetId?, text?, route?, say?}`.
- Registry: add `label`/`kind` metadata + tab targets (Home/Products/
  MyDairy/Cart/Profile) + snapshot builder (route from router state +
  all live targets with measured rects, capped/sorted).
- Client loop in store: snapshot → step call → execute visibly
  (dot/highlight/type) → history append → repeat (max ~12 steps, abortable,
  double-tap stop unchanged). Sensitive targets (address Save, support
  Send, place-order paths) hard-guarded: highlight + pause for human tap.
- Delete VoiceOverlay card flow for tasks (wake → listen once → loop;
  ask-user → pill text + one listened answer). Typed chat remains.

**Phase 2:** screenshot attach.
- Add `react-native-view-shot`, capture root view each step, downscale
  (~540px JPEG) via image-manipulator, attach to the same screen-step call.
- Model may return element-ID actions (preferred) or point actions for
  diagnosis; client snaps points to nearest registered element within a
  tolerance, else dot-only visual + log (never blind-taps unknown pixels
  for sensitive actions).

**Phase 3:** cleanup + QA.
- Remove scripted flow builders + card-triggered execution once loop QA
  passes the same 19 scenarios (transcript-driven), rebuild APK, on-device
  voice verification with owner.

## 6. Risks / open items

- Reasoning latency variance: mitigate with short-action prompt contract,
  per-call token caps sized to ~1200 output tokens, and prompt-prefix
  caching (cached input is ~35× cheaper and faster).
- Grounding trust: never execute a sensitive action from coordinates alone;
  ID-based or human-tap only.
- Privacy approval: Phase 2 uploads screenshots (PII-bearing) to Meta via
  our server each step — needs explicit owner acceptance; Phase 1 avoids it.
- Registry completeness determines Phase-1 sight: every screen the agent may
  visit must register its interactive elements (tracked in AG-14).

## 7. Decision requested

Approve **D phased (snapshot loop first, screenshot attached in Phase 2)**,
or **C vision-first** (accepting latency/misclick/privacy costs), or
**B snapshot-only** (no screenshots ever). Implementation starts on approval.
