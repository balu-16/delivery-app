import { z } from 'zod';
import { sql } from 'kysely';
import { hashCanonical } from '../../../common/idempotency/idempotency.js';
import { uuidV7 } from '../../../common/ids/ids.js';
import type { Database, Json, TransactionContext } from '../../../platform/database/database.js';
import type { AddressOperations } from '../../addresses/contracts/addresses.js';
import type { CartService } from '../../cart/contracts/cart.js';
import type { AgentCard } from '../contracts/agent.js';
import { assertQuantity, sanitizeAgentText } from './guards.js';
import type { AgentToolKit } from './tool-kit.js';
import { lockAgentThread } from './security.js';
import { productLabel, SCREEN_TASK_NOTE, screenTaskCard } from './screen-task.js';
import {
  assertWriteCandidate,
  requestedAddQuantity,
  stableOperationHash,
  type AgentCandidateStore,
} from './product-candidates.js';
import { canonicalProductKey, type ExactCandidate } from './product-resolver.js';

/**
 * Chat write tools never change data the customer cannot see. Cart,
 * address and support tools validate their input against real data, then
 * return a proposal: a prefilled screen (`open_screen`) or a `screen_task`
 * card the customer taps so the on-screen agent performs it visibly.
 * Explicit card taps (actions API, older clients) still use
 * addAgentCartItem below; orders, cancellations and refunds stay on the
 * draft + Approve path in confirm-tools.
 */
interface Dependencies {
  db: Database;
  addresses: AddressOperations;
  cart: CartService;
}
interface Context {
  userId: string;
  threadId: string;
  maxQuantity: number;
  userText?: string;
  clientMessageId?: string;
  candidates?: AgentCandidateStore;
}
interface CartWriteOptions {
  noteId?: string;
  displayedCardPrice?: string;
  /** A confirmed choice joins the caller's locked transaction. */
  tx?: TransactionContext;
}

/**
 * Resolve a variant the model names but did not search for in this turn
 * (e.g. answering a size question from the previous turn). Catalog truth
 * only: published, not deleted, listed at some store. Listed is enough —
 * manual cart adds succeed the same way and stock is enforced at order
 * review, so agent adds behave identically. Returns a candidate carrying
 * the DB price so the write proceeds at the real price instead of
 * CANDIDATE_NOT_RESOLVED/PRICE_CHANGED loops.
 */
async function resolveVariantCandidate(
  deps: Dependencies,
  variantId: string,
  maxPerOrder: number,
): Promise<ExactCandidate | undefined> {
  const rows = await sql<{
    product_id: string;
    name: string;
    variant_name: string;
    selling_paise: string;
  }>`
    SELECT p.id::text AS product_id, p.name, v.name AS variant_name, price.selling_paise::text AS selling_paise
    FROM catalog_variants v
    JOIN catalog_products p ON p.id = v.product_id
    JOIN catalog_global_prices price ON price.variant_id = v.id
    WHERE v.id = ${variantId}::uuid AND v.deleted_at IS NULL AND p.deleted_at IS NULL AND p.published
      AND EXISTS (
        SELECT 1 FROM store_inventory i
        WHERE i.variant_id = v.id AND i.listed
      )
  `.execute(deps.db);
  const row = rows.rows[0];
  if (!row) return undefined;
  return {
    productId: row.product_id,
    variantId,
    productKey: canonicalProductKey(row.name),
    phrase: row.name,
    name: row.name,
    variantName: row.variant_name,
    sellingPaise: row.selling_paise,
    availability: 'AVAILABLE',
    maxPerOrder,
  };
}

/** Normalized containment core (pure, unit-tested): remove every longer
 * product name from the conversation key, then check the product still
 * appears. Normalization strips case/spaces/hyphens so catalog
 * "Buttermilk" matches spoken "butter milk" and "butter-milk". */
export function mentionSurvivesLongerNameStrip(
  conversation: string,
  nameVariants: string[],
  longerNames: string[],
): boolean {
  const normKey = (value: string) =>
    [...value.toLowerCase()]
      .filter((ch) => {
        const cp = ch.codePointAt(0)!;
        return (
          (cp >= 0x30 && cp <= 0x39) ||
          (cp >= 0x61 && cp <= 0x7a) ||
          (cp >= 0x900 && cp <= 0x97f) ||
          (cp >= 0xc00 && cp <= 0xc7f)
        );
      })
      .join('');
  const keys = nameVariants.map(normKey).filter(Boolean);
  let haystack = normKey(conversation);
  if (!keys.some((key) => haystack.includes(key))) return false;
  for (const longerName of longerNames) {
    const longerKey = normKey(longerName);
    if (!keys.some((key) => longerKey.includes(key) && longerKey !== key)) continue;
    haystack = haystack.split(longerKey).join(' ');
  }
  return keys.some((key) => haystack.includes(key));
}

/** True when the customer mentioned this product outside any longer product
 * name that merely contains it ("butter" inside "butter milk" does not count
 * as mentioning Butter, but "butter milk and butter" does). */
async function mentionedOutsideLongerNames(
  deps: Dependencies,
  resolved: ExactCandidate,
  conversation: string,
): Promise<boolean> {
  const nameVariants = [resolved.phrase, resolved.name, resolved.name.replace(/milk$/i, ' milk')];
  let longerNames: string[];
  try {
    const rows = await sql<{ name: string }>`
      SELECT name FROM catalog_products
      WHERE published AND deleted_at IS NULL AND id <> ${resolved.productId}::uuid
        AND length(name) > length(${resolved.name})
        AND lower(name) LIKE ANY (
          SELECT '%' || w || '%' FROM unnest(string_to_array(lower(${resolved.name}), ' ')) AS w
        )
      ORDER BY length(name) DESC LIMIT 50
    `.execute(deps.db);
    longerNames = rows.rows.map((row) => row.name);
  } catch {
    return false;
  }
  return mentionSurvivesLongerNameStrip(conversation, nameVariants, longerNames);
}

async function recentUserTexts(deps: Dependencies, threadId: string): Promise<string[]> {
  try {
    const rows = await sql<{ text: string }>`
      SELECT text FROM agent_messages
      WHERE thread_id = ${threadId}::uuid AND role = 'user'
      ORDER BY created_at DESC, id DESC LIMIT 6
    `.execute(deps.db);
    return rows.rows.map((row) => row.text);
  } catch {
    return [];
  }
}

interface CartWriteInput {
  variantId: string;
  quantity: number;
  addressId?: string;
  displayedUnitPricePaise?: string;
  mode: 'set' | 'add';
}

/**
 * Shared cart-request validation: quantity bounds and, for model-initiated
 * requests, the same-message candidate / cross-turn mention checks. Used by
 * real writes (card taps) and by proposals, so a proposal only ever names a
 * product the server resolved.
 */
async function resolveCartWrite(
  deps: Dependencies,
  context: Context,
  input: CartWriteInput,
  toolCallId: string,
  noteId?: string,
): Promise<{
  input: CartWriteInput;
  guarded: boolean;
  serverPriced: boolean;
  match?: ExactCandidate;
}> {
  assertQuantity(input.quantity, context.maxQuantity, input.mode === 'set');
  if (!toolCallId || toolCallId.length > 200) throw new Error('INVALID_INPUT');
  // Model-initiated writes must name a variant the server resolved for this
  // same message; explicit taps on an owned product card (noteId) keep the
  // existing card-action checks instead.
  const guarded =
    !noteId && context.candidates !== undefined && context.clientMessageId !== undefined;
  let serverPriced = false;
  if (guarded) {
    const candidates = context.candidates!.get(context.userId, context.clientMessageId!);
    let match: ExactCandidate;
    try {
      match = assertWriteCandidate(candidates, input);
      serverPriced = true;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'CANDIDATE_NOT_RESOLVED') throw error;
      let resolved: ExactCandidate | undefined;
      try {
        resolved = await resolveVariantCandidate(deps, input.variantId, context.maxQuantity);
      } catch {
        resolved = undefined;
      }
      if (!resolved) throw error;
      // Cross-turn adds are legitimate only for products this conversation
      // actually discussed (e.g. answering a size question from the last
      // turn). A variant the customer never mentioned (buttermilk→butter
      // confusion) stays blocked.
      const conversation = [
        context.userText ?? '',
        ...(await recentUserTexts(deps, context.threadId)),
      ].join(' ');
      if (!(await mentionedOutsideLongerNames(deps, resolved, conversation))) throw error;
      match = resolved;
      serverPriced = true;
      input = { ...input, displayedUnitPricePaise: resolved.sellingPaise };
    }
    const quantity = context.userText
      ? requestedAddQuantity(context.userText, match, candidates ?? [match])
      : null;
    if (quantity !== null) {
      assertQuantity(quantity, context.maxQuantity, false);
      if (quantity > match.maxPerOrder) throw new Error('INVALID_QUANTITY');
      input = { ...input, mode: 'add', quantity, displayedUnitPricePaise: match.sellingPaise };
    }
    return { input, guarded, serverPriced, match };
  }
  return { input, guarded, serverPriced };
}

/** Absolute quantity writes are audited and replayed by the model's tool-call id. */
async function writeAgentCart(
  deps: Dependencies,
  context: Context,
  requested: CartWriteInput,
  toolCallId: string,
  { noteId, displayedCardPrice, tx: choiceTx }: CartWriteOptions = {},
) {
  const resolved = await resolveCartWrite(deps, context, requested, toolCallId, noteId);
  const { guarded, serverPriced } = resolved;
  const input = resolved.input;
  if (
    !choiceTx &&
    input.addressId &&
    !(await deps.addresses.list(context.userId)).some((item) => item.id === input.addressId)
  )
    throw new Error('ADDRESS_NOT_FOUND');
  const hash = guarded
    ? stableOperationHash({
        messageId: context.clientMessageId!,
        variantId: input.variantId,
        quantity: input.quantity,
        mode: input.mode,
        ...(input.addressId ? { addressId: input.addressId } : {}),
        ...((input.displayedUnitPricePaise ?? displayedCardPrice)
          ? { displayedUnitPricePaise: (input.displayedUnitPricePaise ?? displayedCardPrice)! }
          : {}),
      })
    : hashCanonical(input);
  const write = async (tx: TransactionContext) => {
    if (!choiceTx) await lockAgentThread(tx, context.userId, context.threadId);
    const prior = await sql<{
      request_hash: string;
      result: Json;
    }>`SELECT request_hash,result FROM agent_tool_operations WHERE thread_id=${context.threadId}::uuid AND user_id=${context.userId}::uuid AND tool_call_id=${toolCallId}`.execute(
      tx,
    );
    if (prior.rows[0]) {
      if (prior.rows[0].request_hash !== hash) throw new Error('IDEMPOTENCY_KEY_REUSED');
      return prior.rows[0].result;
    }
    if (guarded) {
      const duplicate = await sql<{
        result: Json;
      }>`SELECT result FROM agent_tool_operations WHERE thread_id=${context.threadId}::uuid AND user_id=${context.userId}::uuid AND request_hash=${hash} LIMIT 1`.execute(
        tx,
      );
      if (duplicate.rows[0]) return duplicate.rows[0].result;
    }
    const cart = await deps.cart.getOrCreateActiveCart(context.userId, input.addressId, tx);
    if (choiceTx && cart.addressId !== (input.addressId ?? null))
      throw new Error('CONCURRENT_MODIFICATION');
    const quantity =
      input.mode === 'add'
        ? Number(cart.lines.find((line) => line.variantId === input.variantId)?.quantity ?? 0) +
          input.quantity
        : input.quantity;
    assertQuantity(quantity, context.maxQuantity, input.mode === 'set');
    const updated = await deps.cart.putItem(context.userId, input.variantId, String(quantity), {
      expectedVersion: cart.version,
      displayedUnitPricePaise: input.displayedUnitPricePaise ?? displayedCardPrice,
      ...(choiceTx || serverPriced ? { acceptPriceChange: true } : {}),
      tx,
    });
    const result = {
      addressId: updated.cart.addressId,
      version: updated.cart.version,
      clamped: updated.clamped,
      items: updated.cart.lines.map((line) => {
        const qty = Number(line.quantity) || 0;
        const unit = Number(line.unitPricePaise) || 0;
        return {
          variantId: line.variantId,
          name: sanitizeAgentText(line.productName, 160),
          quantity: line.quantity,
          unitPricePaise: line.unitPricePaise,
          lineTotalPaise: qty * unit,
        };
      }),
      totalPaise: updated.cart.lines.reduce(
        (sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.unitPricePaise) || 0),
        0,
      ),
      itemCount: updated.cart.lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0),
      issues: updated.cart.issues.map((issue) => ({ code: issue.code })),
    } as unknown as Json;
    await sql`INSERT INTO agent_tool_operations(thread_id,tool_call_id,user_id,request_hash,result) VALUES(${context.threadId}::uuid,${toolCallId},${context.userId}::uuid,${hash},${JSON.stringify(result)}::jsonb)`.execute(
      tx,
    );
    if (noteId) {
      await sql`INSERT INTO agent_messages(id,thread_id,role,text,client_message_id) VALUES(${uuidV7()}::uuid,${context.threadId}::uuid,'system_note','Added an item to the cart from a product card.',${noteId}::uuid) ON CONFLICT(thread_id,client_message_id) DO NOTHING`.execute(
        tx,
      );
      await sql`UPDATE agent_threads SET last_message_at=clock_timestamp() WHERE id=${context.threadId}::uuid`.execute(
        tx,
      );
    }
    await sql`INSERT INTO audit_log(id,actor_id,action,subject_type,subject_id,details) VALUES(${uuidV7()}::uuid,${context.userId}::uuid,'AGENT_CART_CHANGED','cart',${updated.cart.cartId},${JSON.stringify({ source: 'AGENT', threadId: context.threadId })}::jsonb)`.execute(
      tx,
    );
    return result;
  };
  return choiceTx ? write(choiceTx) : deps.db.transaction().execute(write);
}
type Writer = ((chunk: unknown) => void) | null | undefined;
function emitCard(writer: Writer, card: AgentCard): void {
  writer?.({ event: 'card', data: card });
}

/**
 * Validated cart change as an on-screen task: nothing is written. The
 * product must resolve exactly as it would for a real write.
 */
export async function proposeAgentCartQuantity(
  deps: Dependencies,
  context: Context,
  input: {
    variantId: string;
    quantity: number;
    addressId?: string;
    displayedUnitPricePaise?: string;
  },
  toolCallId: string,
): Promise<{ card: AgentCard; task: string }> {
  const resolved = await resolveCartWrite(deps, context, { ...input, mode: 'set' }, toolCallId);
  if (
    input.addressId &&
    !(await deps.addresses.list(context.userId)).some((item) => item.id === input.addressId)
  )
    throw new Error('ADDRESS_NOT_FOUND');
  let item = resolved.match;
  if (!item) {
    try {
      item = await resolveVariantCandidate(deps, input.variantId, context.maxQuantity);
    } catch {
      item = undefined;
    }
  }
  if (!item) throw new Error('CANDIDATE_NOT_RESOLVED');
  const quantity = resolved.input.quantity;
  const name = productLabel(item.name, item.variantName);
  const sized = item.variantName
    ? `${sanitizeAgentText(item.name, 160)} (${sanitizeAgentText(item.variantName, 80)})`
    : name;
  const task =
    resolved.input.mode === 'add'
      ? `Add ${quantity} × ${name} to the cart`
      : quantity === 0
        ? `Remove ${sized} from the cart`
        : `Set ${sized} to ${quantity} in the cart`;
  const card = screenTaskCard({
    title: quantity === 0 ? 'Remove from cart' : 'Update your cart',
    description: task,
    task,
  });
  return { card, task: String(card.payload.task) };
}

export function addAgentCartItem(
  deps: Dependencies,
  context: Context,
  input: {
    variantId: string;
    quantity: number;
    addressId?: string;
    displayedUnitPricePaise?: string;
  },
  toolCallId: string,
  options?: CartWriteOptions,
) {
  return writeAgentCart(deps, context, { ...input, mode: 'add' }, toolCallId, options);
}

export function createWriteTools(deps: Dependencies, context: Context, kit: AgentToolKit) {
  return [
    kit.define(
      'save_address',
      'Prefill the address screen with a written address only when the customer explicitly asks you to add or save it and supplies the street, PIN, contact name and Indian mobile number in this conversation. Never invent a location or any field. This saves nothing: the customer checks the details on screen and taps Save themselves.',
      z.object({
        line1: z.string().min(1).max(200),
        line2: z.string().max(200).optional(),
        pincode: z.string().regex(/^\d{6}$/),
        contactName: z.string().min(1).max(120),
        contactPhone: z.string().regex(/^(?:\+91)?[6-9]\d{9}$/),
      }),
      async (input, runtime) => {
        // Anti-invention guard over the whole conversation: every field must
        // have been typed by the customer in this thread (current or earlier
        // messages), never invented by the model.
        const history = await sql<{ text: string }>`
          SELECT text FROM agent_messages
          WHERE thread_id = ${context.threadId}::uuid AND role = 'user'
          ORDER BY created_at DESC, id DESC LIMIT 6
        `
          .execute(deps.db)
          .then((result) => result.rows.map((row) => row.text))
          .catch(() => [] as string[]);
        const source = [context.userText ?? '', ...history].join('\n');
        const asksToSave =
          /\b(add|save|create|store)\b[\s\S]{0,100}\b(address|location)\b|\b(address|location)\b[\s\S]{0,100}\b(add|save|create|store)\b/i.test(
            source,
          );
        const normalized = (value: string) =>
          value
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
            .replace(/\s+/g, ' ');
        const inSource = (value: string) => normalized(source).includes(normalized(value));
        const phone = input.contactPhone.replace(/^\+91/, '');
        const phonePresent = [context.userText ?? '', ...history].some((text) =>
          text.replace(/\D/g, '').includes(phone),
        );
        if (
          !asksToSave ||
          !inSource(input.line1) ||
          !inSource(input.contactName) ||
          !phonePresent ||
          !source.includes(input.pincode) ||
          (input.line2 && !inSource(input.line2))
        )
          throw new Error('ADDRESS_SAVE_NOT_REQUESTED');
        if (!runtime.toolCallId) throw new Error('INVALID_INPUT');
        const line2 = input.line2?.trim();
        // Same open_screen payload as the address cards in read-tools: the
        // client fills the form visibly and the customer taps Save.
        if (kit.showCardOnce('address-proposal'))
          emitCard(runtime.writer, {
            cardId: uuidV7(),
            type: 'info',
            payload: {
              title: 'Review your address',
              description: 'Check the details on the address screen, then tap Save.',
              options: [
                {
                  label: 'Review address',
                  action: 'open_screen',
                  payload: {
                    screen: 'addresses',
                    line1: input.line1.trim(),
                    ...(line2 ? { line2 } : {}),
                    pincode: input.pincode,
                    contact: input.contactName.trim(),
                    phone,
                  },
                },
              ],
            },
          });
        return {
          proposed: true,
          note: 'The customer reviews the prefilled address on screen and taps Save themselves. Do not say it is saved.',
        };
      },
    ),
    kit.define(
      'set_cart_item_qty',
      'Prepare an on-screen task that changes the quantity of a product after the customer asks to change the cart. Use only a variant id from the exact matches returned by product search for this same message. For a new item, pass the current displayed price returned by search. Use zero only when explicitly asked to remove an item. This changes nothing by itself: the customer taps Do it on screen and Milo makes the change visibly.',
      z.object({
        variantId: z.string().uuid().describe('A product variant id returned by search'),
        quantity: z.number().int().min(0).describe('Desired total quantity; zero removes the item'),
        addressId: z.string().uuid().optional().describe('Optional saved address id'),
        displayedUnitPricePaise: z
          .string()
          .regex(/^(0|[1-9][0-9]{0,11})$/)
          .optional()
          .describe('Current sellingPaise returned by product search'),
      }),
      async (input, runtime) => {
        const { card, task } = await proposeAgentCartQuantity(
          deps,
          context,
          input,
          runtime.toolCallId,
        );
        emitCard(runtime.writer, card);
        return { proposed: true, task, note: SCREEN_TASK_NOTE };
      },
    ),
    kit.define(
      'clear_cart',
      'Prepare an on-screen task that empties the cart, only when the customer asks to clear it or to remove everything. Never use this to make room for a new order without asking. This changes nothing by itself: the customer taps Do it on screen.',
      z.object({}),
      async (_input, runtime) => {
        if (!runtime.toolCallId || runtime.toolCallId.length > 200)
          throw new Error('INVALID_INPUT');
        const cart = await deps.cart.get(context.userId);
        const items = cart?.lines.length ?? 0;
        if (!items) return { proposed: false, itemCount: 0, note: 'The cart is already empty.' };
        const card = screenTaskCard({
          title: 'Empty your cart',
          description: `Removes ${items} item${items === 1 ? '' : 's'} from your cart.`,
          task: 'Remove every item from the cart',
        });
        emitCard(runtime.writer, card);
        return {
          proposed: true,
          itemCount: items,
          task: card.payload.task,
          note: SCREEN_TASK_NOTE,
        };
      },
    ),
    kit.define(
      'select_address_for_order',
      'Prepare an on-screen task that chooses a saved delivery address for the cart. This may switch the serving store and re-check the cart items. Use the ids returned by list_addresses only. This changes nothing by itself: the customer taps Do it on screen.',
      z.object({ addressId: z.string().uuid().describe('A saved address id from list_addresses') }),
      async (input, runtime) => {
        if (!runtime.toolCallId || runtime.toolCallId.length > 200)
          throw new Error('INVALID_INPUT');
        const addresses = await deps.addresses.list(context.userId);
        const selected = addresses.find((address) => address.id === input.addressId);
        if (!selected) throw new Error('ADDRESS_NOT_FOUND');
        const place = `${sanitizeAgentText(selected.line1, 200)}, ${selected.pincode}`;
        const card = screenTaskCard({
          title: 'Use this delivery address',
          description: place,
          task: `Choose the delivery address ${place}`,
        });
        emitCard(runtime.writer, card);
        return { proposed: true, task: card.payload.task, note: SCREEN_TASK_NOTE };
      },
    ),
    kit.define(
      'report_order_issue',
      'Prepare an on-screen task that reports a missing, damaged, wrong or late item to support, or asks for a person. This sends nothing by itself: the customer taps Do it on screen and taps Send themselves.',
      z.object({
        category: z
          .enum(['missing_item', 'damaged', 'wrong_item', 'late', 'other'])
          .describe('The customer’s issue category'),
        orderId: z.string().uuid().optional().describe('The relevant order id, if known'),
        description: z
          .string()
          .min(1)
          .max(1000)
          .describe('Short factual description supplied by the customer'),
      }),
      async (input, runtime) => {
        if (!runtime.toolCallId || runtime.toolCallId.length > 200)
          throw new Error('INVALID_INPUT');
        const body = sanitizeAgentText(input.description, 1000).replace(/\s+/g, ' ');
        if (!body) throw new Error('INVALID_INPUT');
        const kind = ISSUE_LABELS[input.category];
        const summary = `${kind}: ${body}`.slice(0, 320);
        const task = input.orderId
          ? `Open order ${input.orderId.slice(0, 8)} and report this problem to support: ${summary}`
          : `Open Help and support and report this problem: ${summary}`;
        const card = screenTaskCard({
          title: 'Report this problem',
          description: 'Milo opens the support screen with your message. You tap Send.',
          task,
        });
        emitCard(runtime.writer, card);
        return { proposed: true, task: card.payload.task, note: SCREEN_TASK_NOTE };
      },
    ),
    kit.define(
      'escalate_to_human',
      'Offer the support screen with a prefilled message when the customer asks for a person, is upset, or the request cannot be handled by the app or this chat. Summarise the issue briefly without personal details. This sends nothing: the customer reviews the message and taps Send themselves.',
      z.object({
        orderId: z.string().uuid().optional().describe('The relevant order id, if known'),
        summary: z
          .string()
          .min(1)
          .max(1000)
          .describe('Short sanitised summary of what the customer needs'),
      }),
      async (input, runtime) => {
        const body = sanitizeAgentText(input.summary, 1000);
        if (!body) throw new Error('INVALID_INPUT');
        emitCard(runtime.writer, {
          cardId: uuidV7(),
          type: 'info',
          payload: {
            title: 'Message our support team',
            description: 'Review the message on the support screen, then tap Send.',
            options: [
              {
                label: 'Review message',
                action: 'open_screen',
                payload: {
                  screen: 'support',
                  message: body,
                  ...(input.orderId ? { orderId: input.orderId } : {}),
                },
              },
            ],
          },
        });
        return {
          proposed: true,
          note: 'The customer reviews the message and taps Send themselves.',
        };
      },
    ),
  ];
}

const ISSUE_LABELS: Readonly<
  Record<'missing_item' | 'damaged' | 'wrong_item' | 'late' | 'other', string>
> = {
  missing_item: 'Missing item',
  damaged: 'Damaged item',
  wrong_item: 'Wrong item',
  late: 'Late delivery',
  other: 'Other problem',
};
