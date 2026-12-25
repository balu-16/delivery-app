import { uuidV7 } from '../../../common/ids/ids.js';
import type { AgentCard } from '../contracts/agent.js';
import { sanitizeAgentText } from './guards.js';

/** Tool note returned with every screen_task proposal. */
export const SCREEN_TASK_NOTE =
  'The customer taps Do it on screen and Milo does it visibly. Never say it is done.';
export const SCREEN_TASK_ACTION_LABEL = 'Do it on screen';
const TASK_MAX = 500;

/**
 * A proposed change the chat may not perform itself. The client shows the
 * card; one tap starts the on-screen agent with `task`, which performs the
 * change through visible taps (sensitive final buttons stay human).
 */
export function screenTaskCard(input: {
  title: string;
  description?: string;
  task: string;
  actionLabel?: string;
}): AgentCard {
  const task = sanitizeAgentText(input.task.replace(/\s+/g, ' '), TASK_MAX);
  if (!task) throw new Error('INVALID_INPUT');
  const description = input.description ? sanitizeAgentText(input.description, 300) : '';
  return {
    cardId: uuidV7(),
    type: 'screen_task',
    payload: {
      title: sanitizeAgentText(input.title, 120) || 'Do this on screen',
      ...(description ? { description } : {}),
      task,
      actionLabel: input.actionLabel ?? SCREEN_TASK_ACTION_LABEL,
    },
  };
}

/** "Amul Taaza Toned Milk 500 ml" from a catalog name and size. */
export function productLabel(name: string, size?: string | null): string {
  const product = sanitizeAgentText(name, 160);
  const variant = size ? sanitizeAgentText(size, 80) : '';
  return variant && variant.toLowerCase() !== product.toLowerCase()
    ? `${product} ${variant}`
    : product;
}
