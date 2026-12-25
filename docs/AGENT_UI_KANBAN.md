> **Superseded (2026-12-25).** This document predates the audit and fix pass in the root `plan.md`. The current agent design, decisions and status live there; treat this file as history only.

# Milo In-App Agentic UI — Kanban

Branch: `features` (from `main@1b8177e`). Goal: Milo visibly performs tasks
inside DairyDirect only — navigates, types, highlights, taps — with a
moving dot cursor, spotlight ring, edge glow, and plain-language narration.
Chat UI unchanged. No TTS anywhere this wave (wake word + STT trigger only;
Meta STT for dictation; server LLM remains Meta muse-ember-1.1 primary).

## Rules of the board

- Max 3 workers (subagents) at any time, disjoint file scopes, no overlaps.
- Sensitive finals (Save address, Send ticket, Place order, Cancel/Refund
  confirm) are never auto-executed: plans pause at the real button and the
  human taps. Order placement only through the existing approve-confirm flow.
- Stop model: double-tap anywhere **on working screens** stops; single taps
  never stop. On the chat screen the catcher is disabled so typing works as
  usual in the background; Stop button + cow tap always work.
- No metrics/debug text to users, ever. Narration is plain language only.
- Every card: tests first where logic is pure, full customer gates, then
  independent audit (max 3 workers) before commit/push/APK.

## Board

### Review
- [ ] AG-07b Final full-suite gate on the committed tree (tsc + full customer jest) — running at commit time

### Done
- [x] AG-00 Branch `features` created from main; design decisions locked with owner (double-tap stop, narration pill during work, no end text/TTS, in-app only)
- [x] AG-01 Foundation: UiRunner engine + flow builders + agentUiStore + AgentActionOverlay (dot cursor, spotlight, narration pill, double-tap stop, edge glow) — audit PASS (Worker 1, round 2)
- [x] AG-02 Screen targets: catalog search/add, cart screen, address fields+save, support composer+send, orders/latest, home offers — audit PASS (Worker 2, round 2; residual documented fallback: tiles beyond first 8 mounted groups fail plan → silent API fallback by design)
- [x] AG-03 Voice rework: Hey-Milo wake + STT kept; ALL TTS paths removed (no greeting/fillers/spoken deltas/completion/error speech; grep `.say(` = 0 in agent/VoiceOverlay); Meta STT dictation unchanged — audit PASS (Worker 3, round 3)
- [x] AG-04 Wiring: visible flows for add_to_cart/cart_choice (visual tap, single API add, cancel aborts), open_screen cart/products/orders(null-oid)/support/address guided fills, order approve = visible review then existing human confirm gate (cancel aborts placement) — audit PASS (Worker 3)
- [x] AG-05 Chat stays live: catcher disabled on /agent (typing works during runs), tab bar reachable, Stop button + cow tap always work — audit PASS
- [x] AG-06 Gates: customer tsc 0 + full jest green; overlay/runner/flows suites green
- [x] AG-07 Independent audit: 3 workers, disjoint scopes, rounds until PASS (remaining: cosmetic NITs only — orders-null duplicate push, lookup label quality, dead profileNameRef, dormant speaker code → AG-08)

### Backlog (later waves)
- [ ] AG-08 Remove now-dormant speaker/TTS code paths entirely (voice-native speaker port, controller pump speech) once wake-only flow is proven on device
- [ ] AG-09 Scroll-to-target for off-screen product tiles (FlatList scrollToIndex) before highlight
- [x] AG-10a QA pass (VM, sequential): 19 voice scenarios (EN/Hinglish/Telugu-transliterated/fuzzy wake, quantity, multi-turn size choice, cart/address/ticket/track/reorder/offers/order approve+cancel, stop mid-search, typed parity, lookup-miss + missing-tile fallbacks) through the real controller→runner→flows chain, every visible action recorded (`docs/QA_VOICE_REPORT.json`, suite `test/qa-voice-tasks.test.ts`). All 19 PASS; speaker calls = 0 throughout. QA found+fixed: trackOrderFlow duplicate navigation. Limits: no emulator/KVM/device on VM (STT bypassed via transcripts; agent cards scripted mirrors; wake audio artifacts at VM scratch `qa-voice-01..03.ogg`)
- [ ] AG-10b On-device QA on the user's phone: rebuild APK from `features`, install, run the same 19 commands by real voice while watching the screen (dot/pill/edge glow, double-tap stop, address Save pause, ticket Send pause, order review cancel)
- [ ] AG-11 Server-side ui.plan events (replace client card-driven triggers if flows need server intent beyond cards)
- [x] AG-12 Screen-state agent loop Phase 1 (snapshot): server `POST /v1/customer/agent/screen-step` (app-map prompt, strict JSON validation, sensitive→ask server guard) + client loop (snapshot→decide→visible execute→history, max 12 steps) — audit PASS (Workers 1+2, round 2)
- [x] AG-13 Speech-to-speech card removed from voice path: VoiceOverlay AssistantCard/conversation deleted; wake → listen once → screen loop; ask→pill question + spoken answer continues loop with history; typed chat screen unchanged (its cards remain chat-only for now)
- [x] AG-14 Tab targets (tab.home/products/cart/profile real presses; cow measure-only, excluded from snapshots) + element labels/kinds/capability flags at all registration sites; sensitive elements (address.save, support.send) hard-guarded both sides (server converts to ask, client highlights + awaits human tap)
- [x] AG-14b Phase-1.5 coverage: cart items + steppers, cart.review, cart.place-order (sensitive), product sheet variants/add/details, header chat/notifications/profile, profile rows/shortcuts, saved-address cards + place suggestions + add-new, order-detail reorder/delivery-code/cancel/cancel-confirm (sensitive) — remaining minor gaps: coupon apply buttons, header location selector, generic dialogs
- [x] AG-16 Phase 2 screenshot attach: root-view JPEG capture (540px q0.6) via view-shot registered in AuthGate (overlays outside captured subtree), attached per step with canonical-base64 server validation + client 800k ceiling degrading to snapshot-only — audit PASS (Worker, round 2)
- [ ] AG-15 On-device voice verification with owner (APK with Phase1+1.5+2 built 2026-12-18, sha256 6677f497…; loop QA green in suites: customer 455/455, server 651/651). Backend restart onto new dist pending a user-present turn (unattended guard blocks service restart); device test: install APK → login → mic permission → Hey Milo tasks watching dot/pill/side-glow, double-tap stop, address Save pause, ticket Send pause, order place-order pause.

## Acceptance per flow
- add/search: products screen → query typed visibly → search submitted → correct card ringed → dot taps + animation → cart updated once (agent API idempotent path).
- cart/offers/track: correct screen reached, target ringed, narration plain.
- address/ticket: fields visibly typed from agent-known draft, plan pauses at Save/Send, human completes.
- order: visible review narration before existing approve gate; double-tap/stop aborts placement; no path places an order without the existing human approval.
- voice: Hey Milo + command → silent work → no speech output at any point; push-to-talk dictation via Meta STT unchanged; chat typing works while a flow runs.
