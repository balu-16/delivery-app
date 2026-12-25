# PROMPT — Complete Project Audit + Best Agentic Approach Decision (produce `plan.md`)

> Hand this whole file to the agent as its task. Then give it the 2-line prompt.
> This pass is **AUDIT + DECISION ONLY**. The deliverable is one file: `plan.md`.
> Do not fix code in this pass. Implementation starts only after the owner approves `plan.md`.

---

## 1. Your role in this pass

You are the **independent audit + architecture-decision agent**, not the implementor yet.

- Analyse the **complete project**, find every mistake/gap, and decide —
  from evidence, not from habit — the **best method and techniques** to make
  the application fully agentic and production-ready.
- **No method is prescribed to you.** Do not assume the current approach is
  right or wrong. Do not copy any prior doc's recommendation (including
  `docs/AGENT_METHOD_ANALYSIS.md`) without re-evaluating it against current
  code and your own measurements. Prior docs are inputs, not decisions.
- Weigh the plausible approaches against each other (§5), choose the best
  one (per surface, if different surfaces genuinely need different methods),
  justify the choice with scored evidence, state what you rejected and why,
  and only then write the feature/fix plan for that choice.
- You MUST NOT edit application code, config, tests, or docs in this pass.
  The only files you may create/modify:
  1. `plan.md` at the project root (the deliverable, format in §8).
  2. Optional read-only audit scripts/output under `docs/audit-evidence/`
     (grep counts, coverage tables, measurement/probe results). Probes must
     not change app behaviour; if you run a throwaway spike, keep it in
     `docs/audit-evidence/` and describe it — do not wire it into the app.
  3. Preserve the existing root `plan.md` first: it currently contains an
     AWS Valkey/Aurora document. Copy it to `docs/plan-valkey-aws.md`
     (lose nothing) **before** writing the new `plan.md`.
- Do not commit or push. End by reporting `git status` proving audit-only scope.
- Never guess or present a preference as fact. Every claim needs evidence:
  `file:line`, a command + real output, a test run, or a measurement you ran.
  Anything you could not verify (no physical device, external API limits you
  could not test) is marked `UNVERIFIED` / `NEEDS-DEVICE` with what would
  verify it.

## 2. Mission — the questions you must answer in `plan.md`

1. **Current state:** How does the agent (Milo) work today, end to end —
   what it can see, what it can do, how it decides, where it is predefined,
   scripted, partial, or silent? (Trace the real code; §4 Phase B.)
2. **Completeness:** Can it operate the **complete** application — every
   screen, every interactive element, every human gesture, in real time —
   or only a subset? Prove it with a computed coverage matrix (§4 Phase A),
   not impressions.
3. **Mistakes:** Every bug, blind spot, unsafe path, silent fallback,
   production risk, and test gap — severity-rated (§6), evidence-cited.
4. **Best approach (your decision, justified):** After weighing all plausible
   methods (§5), what is the correct technique set to make the complete
   application agentic and production-ready — per surface if needed — and
   what did you reject, why, and what evidence would change your mind?
5. **Fix plan:** The features to implement and the order to implement them,
   derived from your findings and your chosen approach — no generic advice,
   every item traceable to a finding, a file, and an acceptance test.

Scope = the whole repo, centred where the agent lives today:

| Area | Path | Why |
|---|---|---|
| Customer app (Expo/RN) | `milk_customer/` | Milo agent, screen knowledge, decision loop, voice/text entry |
| Agent client | `milk_customer/src/agent/`, `milk_customer/store/agentUiStore.ts`, `milk_customer/components/connected/AgentActionOverlay.tsx`, `VoiceOverlay.tsx` | How it sees/acts today |
| Agent server | `server/src/modules/agent/`, `server/src/surfaces/customer/agent/customer.controller.ts` | Step endpoint, model prompting, validation, guards |
| Other surfaces | `milk_admin/`, `milk_store/`, `delivery_partner_app/`, `server/store_manager_web/` | Agent present or not? Different platforms may warrant different methods — decide, don't assume |
| Docs/history | `docs/AGENT_*.md`, `server/docs/agent/*`, READMEs | Leads to re-verify, never evidence by themselves |

Record in `plan.md` first: branch, `git log -1` hash, date. Audit that tree only.

## 3. The outcome to audit against (goals, NOT methods)

The owner wants the complete application agentic — the agent able to work
the app like a human, in real time, on any screen — ready for production.
Judge the current state and every candidate approach against these
**outcomes**. How to achieve them is your decision (§5); do not let any
preferred technique in your head override these outcomes:

1. **Sees everything:** every screen and every interactive element (incl.
   dialogs, sheets, prompts, loading/empty/error states, off-screen list
   items) is perceivable to the agent with correct identity, kind, state/
   value, and position — the screen as it is *now*, after the last action.
2. **Can do anything a human can:** every gesture the UI supports (tap,
   type/clear, select, stepper, toggle, tab, navigate, back, open/close,
   scroll incl. scroll-to-item, swipe if used, location/schedule picking…)
   has an agent equivalent, executed visibly on the real app in real time
   while the user watches — no invisible state changes behind the scenes.
3. **Decides for itself, live:** each next step is chosen from the current
   screen and the goal, re-planned after every action and every surprise
   (screen changed, target gone, dialog appeared, error). Fixed step
   sequences written in advance are the opposite of this — wherever the
   current app relies on them, quantify it; wherever your chosen approach
   would still need any fixed element, justify exactly why and bound it.
4. **Recovers:** stale/missing target, off-screen item, unexpected dialog,
   network/model failure, malformed model output, capture failure →
   re-observe/re-plan/retry within bounds, or ask the user plainly.
   Never silent wrong action, hang, or fake success.
5. **Safe:** sensitive finals (place order, pay, save address, send ticket,
   cancel/refund, delete, logout, subscription/payment confirmations,
   permission grants — verify the real list in code) can **never** be
   auto-executed; the agent fills/navigates/highlights and the human
   confirms. Stop (double-tap/Stop button/cow tap — verify real controls)
   always works instantly, incl. mid-call; single run at a time.
6. **Equal entry channels:** voice and typed text reach the same capability;
   model questions can be answered by either and the work continues.
7. **Production-real:** latency/step budget, timeouts, token/cost at scale,
   cancellation, redacted logging sufficient to replay any run, privacy of
   whatever leaves the device (record what, to whom, retention — and flag
   if no explicit owner decision exists), graceful degradation, plain-
   language user-facing states (never debug/metrics/raw errors in UI),
   and tests that *prove* 1–6 — including a guard so future screens/
   elements cannot silently become invisible to the agent.

Red-flag patterns to hunt and quantify wherever they exist today —
whatever technique replaces them is your §5 decision:
scripted/pre-written flow sequences; card-triggered execution scripts;
hard-coded navigation/product/cart logic bypassing the live screen;
silent API-only fallbacks that change data invisibly when the visible
path fails; partial element whitelists leaving same-screen elements
invisible; blind coordinate actions landing on the wrong element or on
sensitive controls; "done" claimed without a successful visible action.

## 4. Method of audit (this is how YOU investigate — the fix method is §5)

### Phase A — Inventory (computed counts, not estimates)
1. Every route under `milk_customer/app/` recursively.
2. Interactive elements per screen (pressables/`onPress`/`TextInput`/
   switches/lists/tabs/gestures/handlers) in `app/` + `components/`.
   Sanity anchor only: ~411 pressable hits pre-audit — recompute.
3. Everything the agent can currently perceive per screen (registrations,
   labels/kinds/states, app-map prompt knowledge on the server).
4. Coverage matrix (§8.4): screen × element — in UI? perceivable? operable?
   state visible? sensitive-guarded? tested? — with file:line.
5. Brief same inventory for the other surfaces: agent present? perceivable
   UI structure (web DOM vs RN tree vs none)?

### Phase B — Trace today's agent end-to-end
Entry (voice/text) → run start → perception (snapshot/tree/screenshot —
whatever exists) → transport → server decision (prompt, schema,
validation) → visible execution → history → next step/ask/done → stop.
Cite every hop with file:line. Mark each hop: truly dynamic, predefined,
or fallback. Note where it can stall, double-run, misclick, or claim
success without acting.

### Phase C — Quantify predefined & silent behaviour
Every scripted sequence, card-trigger, hard-coded path, API shortcut and
silent fallback: location, still reachable in production? (evidence),
how often/what it touches, visible or silent. Dead code that can be
re-triggered still counts.

### Phase D — Gesture gap analysis
Table: every human gesture the UI supports × agent equivalent today ×
visible? × tested? Include back, clear-text, scroll-to-item, sheets/
dialogs, permission prompts, location picking, schedule/variant/quantity/
coupon/header-location controls, generic dialogs — verify current state
of anything prior docs suspected; don't copy old notes as findings.

### Phase E — Measure what matters (evidence for §5)
Where a claim affects the method decision, measure it if you can:
per-step latency, tokens/request, screenshot size/cost, accuracy of any
grounding/acting mechanism on the real screens (use existing tests,
fixtures, or a spike in `docs/audit-evidence/`), failure rates of
invalid model output, test-suite results. Real numbers beat adjectives;
unmeasurable here → `UNVERIFIED` + the exact experiment that would settle it.

### Phase F — Server side
Auth, prompt/app-map completeness vs Phase-A inventory (mismatches both
ways are findings), output validation, invalid-decision handling,
sensitive-action enforcement, rate/timeout/cost controls, logging +
PII/secrets redaction, replayability of a run from logs alone.

### Phase G — Safety & stop (try to break it)
In code/tests, attempt: sensitive auto-execute, blind/wrong-target act,
unknown route, double-run, stop during model call/typing/timer.
Report what actually prevents each — client guard, server guard, both, none.

### Phase H — Run the gates (real output only)
Typecheck + full Jest for `milk_customer`; typecheck/lint (if configured)
+ full Jest for `server`; name every agent-specific suite and its result.
Paste counts/exit codes into `plan.md` §8.2. A gate you cannot run is
`UNVERIFIED` with the exact error — never PASS by assumption.

## 5. Deciding the best approach — required, and method-neutral

Before writing any fix, you must evaluate the candidate approaches and
**decide**. Candidates to consider (add/remove/merge as the code warrants —
this list is a thinking checklist, not a mandated shortlist):

- Structured screen representation fed to the model (element tree/registry
  snapshots, accessibility-tree style data, web DOM/accessibility APIs on
  web surfaces) with actions addressed to elements.
- Pixel/vision-based perception (screenshots to a multimodal model,
  coordinates or grounded elements).
- Hybrid combinations (structured + vision, in either direction of trust).
- Platform-native introspection/automation hooks available to these stacks
  (RN/React navigation & view hierarchy, web accessibility APIs, test-
  driver style element addressing) — verify what each platform here can
  *actually* do; a technique that needs raw touch synthesis the platform
  forbids is not a candidate, and your plan must say so with evidence.
- Direct API/tool actions by the agent vs acting through the visible UI —
  and any principled middle ground, with its visibility/logging rules.
- Human-in-the-loop confirmation patterns for sensitive finals.
- Keeping, converting, or deleting any predefined flows — per flow, with
  the coverage precondition that must exist first.

For each candidate, score against these criteria (weights are your call —
state them and defend them): complete-app coverage (incl. unseen/future
screens), action generality & precision (wrong-element risk), real-time
latency & behaviour on slow networks, token/cost at production scale,
privacy/security (what leaves the device, injection/prompt-manipulation
surface from screen content), safety enforceability, recovery from drift,
maintainability & drift-resistance (new screen added tomorrow), testability/
evaluability, implementation effort & risk on *this* codebase, exit/degrade
behaviour. Use Phase-E measurements and code evidence wherever possible;
label judgement calls as judgement.

Then decide — possibly different methods per surface (e.g. RN customer app
vs web admin) if the evidence says so. Your plan must include (§8.5):
the scoring matrix, weights + rationale, the chosen approach per surface,
what was rejected and the decisive evidence against each, residual risks
of the choice, what future evidence would overturn it, a validation plan
(spikes/tests/scenarios that must pass before full commitment), and the
migration path from today's implementation to the chosen one.

## 6. Severity, categories, effort

- **P0** — violates a §3 outcome outright or blocks production: whole
  screen/area inoperable; sensitive action auto-executable; core task only
  possible via predefined/silent path; run unstoppable; invisible data
  change. **P1** — major gap: missing gesture, unreachable off-screen
  items, wrong-element risk, no recovery, no coverage guard, unhandled
  invalid model output. **P2** — fix before/soon after launch: latency/
  cost, weak labels, logging/redaction gaps, dead code, missing tests.
  **P3** — polish/doc drift.
- Category per finding: `BUG` · `MISSING-FEATURE` · `PREDEFINED-DEBT` ·
  `COVERAGE-GAP` · `SAFETY` · `PRODUCTION` · `TEST-GAP` · `DOC-DRIFT`.
- Effort `S` (<½d) / `M` (1–2d) / `L` (3d+ or needs device/owner decision).
  Dependencies between findings stated explicitly.

## 7. Scenario matrix (verify or mark honestly)

Per scenario: test exists? ran it? result? device-truth? Status one of
`TESTED-PASS` / `TESTED-FAIL` / `CODE-ONLY` / `NEEDS-DEVICE`. Cover at
least: add/search product (incl. off-screen), quantity/stepper/remove,
coupon if present, checkout-to-pause, address add/edit-to-pause + location
pick, track/reorder/cancel(to-pause), my-dairy subscription ops, wallet/
referrals/notifications reached, support ticket-to-pause, product-page
variants, profile edits, logout (must never auto-run), every-tab navigation
by voice/text, ask→answer by voice and by text, stop three ways mid-run,
target-vanishes/dialog-pops/offline mid-run, impossible command → honest
plain refusal, and the analysis question: developer adds a screen tomorrow
— what silently breaks?

## 8. Required format of `plan.md` (exactly these headings)

```markdown
# Delivery Project — Complete Agentic Audit, Approach Decision & Fix Plan

- Audited: <date> · Branch: <branch> · Commit: <hash> · Pass: audit+decision only (no code changed)
- Scope: whole repo; agent-centred per prompt.md §2 · Method: prompt.md §4 · Gates: §2 below

## 1. Executive verdict
- Verdict on today's app vs §3 outcomes: AGENTIC / PARTIALLY / NOT — justify ≤5 lines
- Outcome scores 1–7: PASS/PARTIAL/FAIL each, one line why
- Coverage (computed): screens __/__ · elements perceivable __/__ ·
  operable __/__ · gestures __/__ · scenarios TESTED-PASS __/__ 
- Chosen approach (one line per surface) + the decisive reason
- Production-ready today? YES/NO — one line why

## 2. Gates run (real output)
Command · where · result (counts/exit code) · verbatim failures.

## 3. How today's agent actually works (trace summary)
End-to-end hop-by-hop with file:line; each hop labelled dynamic /
predefined / fallback; current action vocabulary; current perception.

## 4. Coverage matrix
Per screen: elements in UI · perceivable · operable · unregistered/
inoperable named with file:line · states handled · tested?
Other surfaces: agent present? UI structure? verdict each.

## 5. Approach decision (the core of this plan)
### 5.1 Candidates considered · 5.2 Criteria & weights (defended) ·
### 5.3 Scoring matrix (per surface if split) · 5.4 Decision + decisive
evidence · 5.5 Rejected alternatives & why · 5.6 Risks of the choice +
what evidence would overturn it · 5.7 Validation plan (spikes/tests/
scenarios gating full commitment) · 5.8 Migration path from today

## 6. Findings (the fix list)
F-01… ordered P0→P3. Each: severity · category · effort · evidence
(file:line / command / measurement) · user impact · repro or scenario ·
fix spec under the §5 decision (files, behaviour) · acceptance test ·
wave · depends-on.

## 7. Features to implement (consolidated checklist)
Every MISSING-FEATURE + PREDEFINED-DEBT from §6, plain checklist, each
→ its F-xx. Plus production-readiness features from the decision (§5).
Nothing tagged so in §6 may be missing here.

## 8. Scenario matrix results
Table per prompt.md §7 with status + evidence + F-xx if failed,
and the NEEDS-DEVICE list for the owner's phone.

## 9. Implementation waves (your proposed order, derived from findings+decision)
Each wave: F-xx included, entry/exit criteria (tests+scenarios that must
pass), dependencies respected, "re-audit after this wave" checkpoint.
Wave boundaries are your proposal — justify the ordering.

## 10. Open questions for the owner
Only owner-decidable items (privacy of screen data leaving device,
sensitive-action list, agent scope for other surfaces, device QA,
budget/latency appetite if it constrains §5). Options + your
recommendation each. Never hide a decision inside a finding.

## 11. Appendix — evidence index
Commands + counts, measurements/spikes, files read, prior-doc claims
re-verified or marked UNVERIFIED, final `git status` (audit-only proof).
```

## 9. Rules of evidence (binding)

Counts from commands (show them). `file:line` for code claims, from the
audited commit. Test claims only from runs you executed this pass.
Device claims are `NEEDS-DEVICE` unless actually run (this VM has no
KVM/emulator — say so plainly where relevant). Code beats docs; doc drift
is a finding. No invented routes/actions/endpoints. A preference without
measurement is labelled judgement, with its weight in §5.2 — the owner
must be able to see exactly where evidence ends and judgement begins.

## 10. Your final message to the owner (after writing `plan.md`)

Short and factual — detail lives in `plan.md`:
1. Verdict + coverage numbers (one block).
2. Every P0: F-xx + title.
3. Your §5 decision in 2–3 lines + the single strongest evidence for it.
4. Gates pass/fail counts (customer + server).
5. `NEEDS-DEVICE` items awaiting the owner's phone.
6. Confirmation: only `plan.md` (+ preserved Valkey doc, + evidence/)
   changed; nothing committed/pushed; implementation awaits approval.

---

*End of prompt. Analyse everything, decide the best approach on evidence, write `plan.md`.*
