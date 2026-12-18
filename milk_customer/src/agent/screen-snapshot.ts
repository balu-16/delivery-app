import { listRegisteredTargets, type AgentTarget } from '@/store/agentUiStore';
import type { UiRect } from '@/src/agent/ui-runner';

/**
 * Structured screen snapshot for the screen-state agent loop: the live
 * route plus every registered visible element with its measured rect,
 * a human label, a semantic kind, and which capabilities it supports.
 * This is what the model "sees" each step (Phase 1; screenshots attach
 * in Phase 2). Elements that cannot be measured right now are omitted —
 * the model only ever receives targets it can act on.
 */

export interface ScreenSnapshotElement {
  id: string;
  label: string;
  kind: string;
  rect: UiRect;
  hasActivate: boolean;
  hasSetText: boolean;
  hasSubmit: boolean;
  hasFocus: boolean;
}

export interface ScreenSnapshot {
  route: string;
  elements: ScreenSnapshotElement[];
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
  if (target.meta?.label) return target.meta.label;
  return id;
}

export async function buildScreenSnapshot(route: string): Promise<ScreenSnapshot> {
  const entries = listRegisteredTargets().filter(
    (entry) => entry.id && !EXCLUDED_IDS.has(entry.id),
  );
  const measured = await Promise.all(
    entries.map(async ({ id, target }): Promise<ScreenSnapshotElement | null> => {
      let rect: UiRect | null = null;
      try {
        rect = await target.measure();
      } catch {
        rect = null;
      }
      if (!rect) return null;
      return {
        id,
        label: inferLabel(id, target),
        kind: inferKind(id, target),
        rect,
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
  return { route, elements };
}
