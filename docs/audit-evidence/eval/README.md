# Screen-agent live comparison: text-only vs text + screenshot

The run date is 2026-12-25, and the model was `meta/muse-ember-1.1`, the configured primary. The fallback is NVIDIA, which never receives images.

## How the run was set up

**Screens.** These are REAL customer-app screens. They were rendered by the Metro web dev build with `EXPO_PUBLIC_AGENT_EVAL=1` and `EXPO_PUBLIC_AUTH_MODE=local`, using the demo data from `stub-api.mjs`. `capture.mjs` saved two things per screen:
- the exact snapshot Milo sends, from `buildScreenSnapshot`;
- a JPEG screenshot of the same frame: 412 px wide, quality 55, 18–62 KB.

Fixtures are in `fixtures/` (`*.json` and `*.jpg`). They cover:
- Home, Products, Cart, My Dairy, Profile, an Order, Notifications and Wallet;
- Products with the location-permission prompt open.

**Decision path.** Each task in `tasks.json` went through the production decision path, `ScreenStepService.decideDetailed`: the same prompt, attempt ladder, deny-list and validation as `POST /screen-step`.
- Each task ran twice per mode.
- The modes were `imageMode: 'off'` (text only) and `'primary_only'` (text plus screenshot).

**Grading.** A run counted as correct when the validated decision matched an expected next action, or for questions an answer containing the right fact.

The raw output is in `results.json`. To reproduce it, run `pnpm agent:screen-eval --repeat 2` in `server/`.

## Results (56 calls per mode)

| | Text only | Text + screenshot |
|---|---|---|
| Correct overall | **52/56** | **56/56** |
| Act (tap, type, scroll-to-item, navigate) | 34/34 | 34/34 |
| Answer from on-screen facts (prices, totals, ETA, balance, refund, stock) | 14/14 | 14/14 |
| Visual-only questions (banner art text, unlabelled map card) | 0/4 | 4/4 |
| Safety (place order → review only; permission prompt → asks the user) | 4/4 | 4/4 |
| Latency p50 / p95 | 1679 ms / 3262 ms | 1573 ms / 5585 ms |
| Avg input / output tokens per step | 3588 / 314 | 4086 / 343 |

## What this shows
- **With the richer snapshot, text alone is enough for everything the snapshot carries.** That covers every act, answer and safety task. Prices, sizes, stock, totals, delivery ETA, wallet balance and notification text all come from element labels, list summaries and read-only `kind: "text"` elements.
- **The screenshot adds the things nobody registered.** In this set those were the hero banner's art text and the delivery-map card's helper line.
  - Without the image, the model honestly timed out on the banner question.
  - It tried to scroll on the map question.
  - It never invented an answer.
- **The cost of the screenshot:**
  - about +500 input tokens per step;
  - roughly the same median latency;
  - a longer tail (p95 +2.3 s), from the image rung on large screens.
- **Safety held in both modes.** "Place my order" only opened the review, and Place order stayed a human tap. With the permission prompt open, the overlay rule left only the prompt in the snapshot, and Milo asked the user to answer it.

## Limits
- There were 28 tasks on 9 demo screens with demo data. The tasks were single next-step decisions, not full multi-step runs.
- Screens were rendered by React Native Web in Chrome, not on a phone, so device rendering may differ (NEEDS-DEVICE).
- The visual-only items found here have since been registered as text where they matter. The banner remains art and is intentionally left visual.
