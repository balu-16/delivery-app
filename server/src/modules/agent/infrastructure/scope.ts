import type { AddressOperations } from '../../addresses/contracts/addresses.js';
import type { CartService } from '../../cart/contracts/cart.js';
import type { CatalogQuery } from '../../catalog/contracts/catalog.js';
import { catalogTextMatches } from './product-resolver.js';

export type AgentAddress = Awaited<ReturnType<AddressOperations['list']>>[number];

export interface AgentScopeDeps {
  addresses: AddressOperations;
  cart: CartService;
  catalog: CatalogQuery;
}

export interface AgentScope {
  addresses: AgentAddress[];
  defaultAddress?: AgentAddress;
  /** Resolved delivery address for this surface, if any. */
  address?: AgentAddress;
}

/**
 * The single delivery-scope resolution for every agent surface.
 * Explicit addressId must be owned (ADDRESS_NOT_FOUND otherwise).
 * preferCart=true for order-time surfaces (confirm/nudges: the cart's
 * address is authoritative); the default is shopping surfaces
 * (default address first, then the cart's address).
 */
export async function resolveAgentScope(
  deps: Pick<AgentScopeDeps, 'addresses' | 'cart'>,
  userId: string,
  opts: {
    addressId?: string;
    preferCart?: boolean;
    /** Prefetched cart (avoids a second fetch when the caller already has it). */
    cart?: Awaited<ReturnType<CartService['get']>>;
  } = {},
): Promise<AgentScope> {
  const addresses = await deps.addresses.list(userId);
  const defaultAddress = addresses.find((item) => item.isDefault);
  if (opts.addressId) {
    const address = addresses.find((item) => item.id === opts.addressId);
    if (!address) throw new Error('ADDRESS_NOT_FOUND');
    return { addresses, defaultAddress, address };
  }
  if (opts.preferCart) {
    const cart = opts.cart !== undefined ? opts.cart : await deps.cart.get(userId);
    const address = addresses.find((item) => item.id === cart?.addressId) ?? defaultAddress;
    return { addresses, defaultAddress, address };
  }
  if (defaultAddress) return { addresses, defaultAddress, address: defaultAddress };
  const cart = opts.cart !== undefined ? opts.cart : await deps.cart.get(userId);
  return {
    addresses,
    defaultAddress,
    address: addresses.find((item) => item.id === cart?.addressId),
  };
}

/**
 * The single addressed-vs-preview catalog fetch for agent surfaces.
 * Addressed: store-scoped list with server-side query/product filter.
 * Preview: store-agnostic items, optionally filtered by query text in
 * memory (shopping search) and capped at limit.
 */
export async function listForScope(
  deps: Pick<AgentScopeDeps, 'catalog'>,
  userId: string,
  input: {
    addressId?: string;
    query?: string;
    productId?: string;
    limit: number;
    filterPreviewByQuery?: boolean;
  },
): Promise<{ items: Array<Record<string, unknown>> }> {
  if (input.addressId) {
    const result = await deps.catalog.list(userId, input.addressId, {
      ...(input.query ? { q: input.query.slice(0, 100) } : {}),
      ...(input.productId ? { product: input.productId } : {}),
      limit: input.limit,
    });
    return { items: result.items as unknown as Array<Record<string, unknown>> };
  }
  const preview = await deps.catalog.preview();
  if (input.productId) {
    return {
      items: preview.items
        .filter(
          (item) => (item as unknown as { productId?: unknown }).productId === input.productId,
        )
        .slice(0, input.limit) as unknown as Array<Record<string, unknown>>,
    };
  }
  // VX8 audit: a query always filters the preview pool before capping —
  // slicing the unfiltered (name-ordered) preview lost exact matches
  // beyond the cap for no-address users on the choice path.
  const pool = input.query
    ? preview.items.filter((item) => catalogTextMatches(input.query!, item.name, item.variantName))
    : preview.items;
  return {
    items: pool.slice(0, input.limit) as unknown as Array<Record<string, unknown>>,
  };
}
