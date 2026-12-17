import { tool, type ToolRuntime } from '@langchain/core/tools';
import { z } from 'zod';
import { isGraphBubbleUp } from '@langchain/langgraph';
import { uuidV7 } from '../../../common/ids/ids.js';
import { performance } from 'node:perf_hooks';
import type { AgentCardType } from '../contracts/agent.js';

/** Customer-facing activity identifiers deliberately contain no internal tool names. */
export const AGENT_ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  list_addresses: 'agent.activity.savedAddresses',
  search_products: 'agent.activity.findProducts',
  get_cart: 'agent.activity.viewCart',
  get_order_history_summary: 'agent.activity.usualItems',
  list_recent_orders: 'agent.activity.recentOrders',
  get_order_details: 'agent.activity.orderDetails',
  get_order_tracking: 'agent.activity.deliveryTracking',
  check_serviceability: 'agent.activity.deliveryAvailability',
  parse_and_validate_address: 'agent.activity.addressDetails',
  get_policy_text: 'agent.activity.policy',
  save_address: 'agent.activity.addressDetails',
  get_wallet_summary: 'agent.activity.wallet',
  set_cart_item_qty: 'agent.activity.updateCart',
  ask_cart_choice: 'agent.activity.cartChoice',
  list_available_coupons: 'agent.activity.offers',
  clear_cart: 'agent.activity.emptyCart',
  select_address_for_order: 'agent.activity.selectAddress',
  report_order_issue: 'agent.activity.orderIssue',
  escalate_to_human: 'agent.activity.contactSupport',
  set_reorder_nudges: 'agent.activity.reminders',
  place_order: 'agent.activity.orderPreparation',
  cancel_order: 'agent.activity.cancellation',
  request_refund: 'agent.activity.refundRequest',
};
export function toolNameForActivity(label: string): string {
  return (
    Object.entries(AGENT_ACTIVITY_LABELS).find(([, value]) => value === label)?.[0] ??
    (label.startsWith('agent.tool.') ? label.slice('agent.tool.'.length) : 'unknown')
  );
}

const safeErrors = [
  'ADDRESS_REQUIRED',
  'ADDRESS_LOCATION_REQUIRED',
  'ADDRESS_SAVE_NOT_REQUESTED',
  'ADDRESS_NOT_FOUND',
  'ADDRESS_LIMIT_REACHED',
  'ORDER_NOT_FOUND',
  'CART_NOT_FOUND',
  'CART_NOT_READY',
  'CART_CHOICE_REQUIRED',
  'CANDIDATE_NOT_RESOLVED',
  'ADDRESS_NOT_SERVICEABLE',
  'INVENTORY_INSUFFICIENT',
  'ITEM_UNAVAILABLE',
  'PRICE_CHANGED',
  'CONCURRENT_MODIFICATION',
  'INVALID_QUANTITY',
  'INVALID_PINCODE',
  'INVALID_CONTACT_PHONE',
  'QUOTE_EXPIRED',
  'COD_NOT_ELIGIBLE',
  'PAYMENT_METHOD_UNAVAILABLE',
  'DRAFT_NOT_PENDING',
  'DRAFT_INVALID',
  'DRAFT_EXPIRED',
  'ACCOUNT_DISABLED',
  'RESOURCE_NOT_FOUND',
  'IDEMPOTENCY_KEY_REUSED',
  'AGENT_ORDER_LIMIT',
  'THREAD_ARCHIVED',
  'RATE_LIMITED',
];
/** Truthful spoken-reason mapping: the model relays detail/hint verbatim in
 * plain words and never invents a different cause (e.g. "out of stock" is
 * only for ITEM_UNAVAILABLE / INVENTORY_INSUFFICIENT). */
const errorDetails: Readonly<Record<string, { detail: string; hint: string; retryable: boolean }>> =
  {
    CANDIDATE_NOT_RESOLVED: {
      detail: 'The item was not matched to a searched product in this message yet.',
      hint: 'Search again, or use ask_cart_choice with the exact product, then try the add once more before telling the customer.',
      retryable: true,
    },
    ITEM_UNAVAILABLE: {
      detail: 'The matched item is currently unavailable.',
      hint: 'Say the item is unavailable and offer an available alternative. Do not give any other reason.',
      retryable: false,
    },
    CART_CHOICE_REQUIRED: {
      detail: 'The size or number of packs still needs to be confirmed.',
      hint: 'Use ask_cart_choice now instead of reporting failure.',
      retryable: true,
    },
    PRICE_CHANGED: {
      detail: 'The price of this item has changed since it was shown.',
      hint: 'Search again to confirm the current price, then try again.',
      retryable: true,
    },
    INVENTORY_INSUFFICIENT: {
      detail: 'Availability changed for an item in the cart.',
      hint: 'Tell the customer availability changed and show the cart so they can review.',
      retryable: false,
    },
    ADDRESS_NOT_SERVICEABLE: {
      detail: 'Delivery is not available to that address yet.',
      hint: 'Say delivery is not available there yet and ask for another saved address or a different area.',
      retryable: false,
    },
    ADDRESS_REQUIRED: {
      detail: 'A delivery address is needed before ordering.',
      hint: 'Ask the customer to add or confirm a delivery address. Adding items to the cart does not need an address.',
      retryable: false,
    },
    PAYMENT_METHOD_UNAVAILABLE: {
      detail: 'The selected payment method is not available for this order.',
      hint: 'Tell the customer that payment method is not available for this order and cash on delivery may be an option. Do not retry the same payment method.',
      retryable: false,
    },
    DRAFT_NOT_PENDING: {
      detail: 'This order confirmation is no longer pending.',
      hint: 'Ask the customer to review their cart and place the order again; do not claim the order exists.',
      retryable: false,
    },
    DRAFT_INVALID: {
      detail: 'The order confirmation details have changed.',
      hint: 'Tell the customer to review the cart and confirm the order again.',
      retryable: false,
    },
    DRAFT_EXPIRED: {
      detail: 'The order confirmation has expired.',
      hint: 'Ask the customer to review their cart and confirm the order again.',
      retryable: false,
    },
    ACCOUNT_DISABLED: {
      detail: 'This account cannot place orders right now.',
      hint: 'Tell the customer their account is currently disabled and suggest contacting support.',
      retryable: false,
    },
    RESOURCE_NOT_FOUND: {
      detail: 'The requested item could not be found.',
      hint: 'Say it could not be found and offer to search again.',
      retryable: false,
    },
    IDEMPOTENCY_KEY_REUSED: {
      detail: 'This action was already submitted with different details.',
      hint: 'Do not retry blindly; show the current cart or order state instead.',
      retryable: false,
    },
  };
const issueCards: Readonly<
  Record<string, { type: AgentCardType; title: string; description: string }>
> = {
  INVENTORY_INSUFFICIENT: {
    type: 'out_of_stock',
    title: 'Availability changed',
    description: 'Some items may no longer be available. Review your cart to choose what to do.',
  },
  ADDRESS_NOT_SERVICEABLE: {
    type: 'delivery_unavailable',
    title: 'Delivery is unavailable here',
    description: 'Try another saved delivery address or check back later.',
  },
  COD_NOT_ELIGIBLE: {
    type: 'payment_unavailable',
    title: 'Cash on delivery is unavailable',
    description:
      'This order cannot currently be paid on delivery. Review your cart or contact support.',
  },
  CART_NOT_READY: {
    type: 'cart_attention',
    title: 'Your cart needs attention',
    description: 'Review your cart for changes before placing this order.',
  },
};
/** Shared validation, loop guard, status events and safe error envelope for tools. */
export class AgentToolKit {
  private count = 0;
  private totalToolMs = 0;
  private readonly calls = new Map<string, number>();
  private readonly shownCards = new Set<string>();
  constructor(private readonly maxCalls: number) {}
  /** Tool invocations so far in this run, for usage accounting. */
  get used(): number {
    return this.count;
  }
  /** Sum of handler durations; concurrent calls and database work can overlap. */
  get toolMs(): number {
    return this.totalToolMs;
  }
  showCardOnce(key: string): boolean {
    if (this.shownCards.has(key)) return false;
    this.shownCards.add(key);
    return true;
  }
  define<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: z.ZodObject<S>,
    handler: (input: z.output<z.ZodObject<S>>, runtime: ToolRuntime) => Promise<unknown>,
  ) {
    return tool(
      async (input, runtime: ToolRuntime) => {
        this.count += 1;
        const fingerprint = `${name}:${JSON.stringify(input)}`;
        this.calls.set(fingerprint, (this.calls.get(fingerprint) ?? 0) + 1);
        if (this.count > this.maxCalls || (this.calls.get(fingerprint) ?? 0) > 2)
          return JSON.stringify({
            ok: false,
            error: { code: 'TOOL_LIMIT_REACHED', retryable: false },
          });
        const labelKey = AGENT_ACTIVITY_LABELS[name] ?? 'agent.activity.processing';
        runtime.writer?.({
          event: 'tool.status',
          data: { labelKey, phase: 'start' },
        });
        const started = performance.now();
        try {
          return JSON.stringify({ ok: true, data: await handler(input, runtime) });
        } catch (error: unknown) {
          if (isGraphBubbleUp(error)) throw error;
          if (error instanceof Error && error.message === 'RUN_ABORTED') throw error;
          const code =
            error instanceof Error && safeErrors.includes(error.message)
              ? error.message
              : 'TOOL_UNAVAILABLE';
          const issue = issueCards[code];
          if (issue)
            runtime.writer?.({
              event: 'card',
              data: {
                cardId: uuidV7(),
                type: issue.type,
                payload: { title: issue.title, description: issue.description },
              },
            });
          const detail = errorDetails[code];
          return JSON.stringify({
            ok: false,
            error: {
              code,
              retryable: detail?.retryable ?? code === 'TOOL_UNAVAILABLE',
              ...(detail ? { detail: detail.detail, hint: detail.hint } : {}),
            },
          });
        } finally {
          this.totalToolMs += performance.now() - started;
          runtime.writer?.({
            event: 'tool.status',
            data: { labelKey, phase: 'end' },
          });
        }
      },
      { name, description, schema },
    );
  }
}
