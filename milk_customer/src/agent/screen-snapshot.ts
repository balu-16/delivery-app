import { Dimensions } from 'react-native';
import { listRegisteredTargets, type AgentTarget } from '@/store/agentUiStore';
import type { UiRect } from '@/src/agent/ui-runner';

/**
 * Structured screen snapshot for the screen-state agent loop: the live
 * route plus every registered visible element with its measured rect,
 * a human label, a semantic kind, and which capabilities it supports.
 * This is what the model "sees" each step (Phase 1; screenshots attach
 * in Phase 2). Elements that cannot be measured right now are omitted —
 * the model only ever receives targets it can act on.
 *
 * Screen-aware filtering (Phase 1 correctness):
 * - When the snapshot route is known, only targets stamped with that
 *   route at registration time are included — a retained pager sibling
 *   (lazy tab scenes stay mounted in _layout) must not leak its elements
 *   into the active scene's snapshot. Each included element carries its
 *   stamp as `route` so the server can re-check it.
 * - When the route is null/unknown (startup edge, before VoiceOverlay's
 *   pathname tracking has published a route), fall back to including all
 *   registered targets: attribution is impossible then, and offering the
 *   elements beats offering none. Off-screen rects are still dropped.
 * - Rects that do not intersect the window are dropped regardless: the
 *   pager keeps neighbouring scenes laid out beside (or below) the
 *   visible one, and their measureInWindow rects sit outside the window.
 *
 * Intentional exclusions (not blind spots):
 * - Pre-auth (AuthGate) screens are deliberately unregistered: the
 *   screen-agent loop only runs signed-in via VoiceOverlay, so no
 *   snapshot is ever requested before sign-in.
 * - BottomSheet backdrop taps are not separate targets: the backdrop is
 *   covered by the sheet.close target (same close handler) that
 *   BottomSheet registers only while visible.
 * - On /agent (chat-self) the VoiceOverlay yields by design, so the
 *   loop is not driven from the chat composer; the composer input and
 *   send button register for snapshot completeness only (send is
 *   sensitive/measure-only), and the orb/feedback controls stay
 *   unregistered as destructive/stop controls.
 */

export interface ScreenSnapshotElement {
  id: string;
  label: string;
  kind: string;
  rect: UiRect;
  /** Registration stamp: the route current when this target registered.
   *  Optional for backward compatibility — absent when the stamp was
   *  unknown (registered before route tracking began). */
  route?: string;
  hasActivate: boolean;
  hasSetText: boolean;
  hasSubmit: boolean;
  hasFocus: boolean;
}

export interface ScreenSnapshot {
  route: string;
  elements: ScreenSnapshotElement[];
}

export interface WindowSize {
  width: number;
  height: number;
}

/** Live window size; `{0,0}` when unavailable (callers then skip the
 *  off-screen check rather than dropping everything). */
export function getWindowSize(): WindowSize {
  try {
    const { width, height } = Dimensions.get('window');
    return { width: width ?? 0, height: height ?? 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

function hasUsableWindow(windowSize: WindowSize): boolean {
  return Number.isFinite(windowSize.width) && Number.isFinite(windowSize.height) && windowSize.width > 0 && windowSize.height > 0;
}

/** True when the rect intersects the window rect [0,0,W,H] at all.
 *  Partially visible elements count as on-screen; fully beside/below
 *  (retained pager scenes) do not. */
export function rectIntersectsWindow(rect: UiRect, windowSize: WindowSize): boolean {
  if (!hasUsableWindow(windowSize)) return true;
  return rect.x < windowSize.width && rect.x + rect.width > 0 && rect.y < windowSize.height && rect.y + rect.height > 0;
}

const MAX_ELEMENTS = 80;
/** The centre cow is the stop control and the chat button exits the
 *  agent context entirely — never offered as targets. */
const EXCLUDED_IDS = new Set(['tab.milo', 'header.chat']);

function inferKind(id: string, target: AgentTarget): string {
  // Sensitive suffix always wins over meta — a mislabelled .save/.send
  // element must never become tappable.
  const lowerId = id.toLowerCase();
  if (lowerId === 'address.save' || lowerId === 'support.send' || lowerId.endsWith('.save') || lowerId.endsWith('.send')) {
    return 'sensitive';
  }
  if (target.meta?.kind) return target.meta.kind.trim().toLowerCase();
  if (id.startsWith('tab.')) return 'tab';
  if (id === 'cart.screen') return 'screen';
  if (id.endsWith('.add')) return 'add-button';
  if (id.startsWith('product:')) return 'product';
  if (id.startsWith('orders')) return 'card';
  if (target.setText) return 'input';
  if (target.activate) return 'button';
  return 'element';
}

function inferLabel(id: string, target: AgentTarget): string {
  // Server rejects labels >160 chars; cap here so one long product/cart
  // label can never hard-reject the whole snapshot.
  const label = target.meta?.label ?? id;
  return label.slice(0, 160);
}

export async function buildScreenSnapshot(
  route: string | null | undefined,
  opts: { windowSize?: WindowSize } = {},
): Promise<ScreenSnapshot> {
  const knownRoute = route ? route : null;
  const windowSize = opts.windowSize ?? getWindowSize();
  const entries = listRegisteredTargets().filter(
    (entry) =>
      entry.id &&
      !EXCLUDED_IDS.has(entry.id) &&
      // Known route: only targets stamped with it. Unknown route: fall
      // back to all (startup edge — see header). A null stamp under a
      // known route is excluded: it cannot be attributed to this route,
      // and useAgentTarget effects re-register on the owner's next
      // render, by which time the stamp is known.
      (!knownRoute || entry.route === knownRoute),
  );
  const measured = await Promise.all(
    entries.map(async ({ id, target, route: stamp }): Promise<ScreenSnapshotElement | null> => {
      let rect: UiRect | null = null;
      try {
        rect = await target.measure();
      } catch {
        rect = null;
      }
      if (!rect) return null;
      if (!rectIntersectsWindow(rect, windowSize)) return null;
      return {
        id,
        label: inferLabel(id, target),
        kind: inferKind(id, target),
        rect,
        ...(stamp ? { route: stamp } : {}),
        hasActivate: Boolean(target.activate),
        hasSetText: Boolean(target.setText),
        hasSubmit: Boolean(target.submit),
        hasFocus: Boolean(target.focus),
      };
    }),
  );
  const elements = measured
    .filter((el): el is ScreenSnapshotElement => el !== null)
    // Interactive elements first (tabs, search, fields, buttons), then
    // visual order — the 80-element cap must never truncate away the
    // controls a task needs in favour of lower-priority cards.
    .sort((a, b) => {
      const ai = a.hasActivate || a.hasSetText || a.hasSubmit ? 0 : 1;
      const bi = b.hasActivate || b.hasSetText || b.hasSubmit ? 0 : 1;
      return ai - bi || a.rect.y - b.rect.y || a.rect.x - b.rect.x;
    })
    .slice(0, MAX_ELEMENTS);
  return { route: knownRoute ?? '', elements };
}
