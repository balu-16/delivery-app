import {
  listForScope,
  type AgentScopeDeps,
} from '../../../src/modules/agent/infrastructure/scope.js';

function fakeCatalog() {
  const items = Array.from({ length: 40 }, (_, i) => ({
    productId: `p${i + 1}`,
    variantId: `v${i + 1}`,
    name: `Product ${String(i + 1).padStart(2, '0')}`,
    variantName: '500 ml',
    sellingPaise: '1000',
    availability: 'IN_STOCK',
    maxPerOrder: 10,
  }));
  return {
    preview: async () => ({ items }),
    list: async () => ({ items: [] }),
  } as unknown as AgentScopeDeps['catalog'];
}

describe('listForScope preview parity (VX8 audit)', () => {
  const catalog = fakeCatalog();

  test('query filters before capping: match beyond cap is found', async () => {
    const result = await listForScope({ catalog }, 'user-1', {
      query: 'Product 40',
      limit: 5,
    });
    expect(result.items.map((item) => item.variantId)).toContain('v40');
  });

  test('unqueried preview is capped at limit', async () => {
    const result = await listForScope({ catalog }, 'user-1', { limit: 5 });
    expect(result.items).toHaveLength(5);
  });

  test('productId filters before capping', async () => {
    const result = await listForScope({ catalog }, 'user-1', {
      productId: 'p39',
      limit: 5,
    });
    expect(result.items.map((item) => item.variantId)).toEqual(['v39']);
  });
});
