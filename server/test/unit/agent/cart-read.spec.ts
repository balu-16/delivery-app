import { isCartReadRequest } from '../../../src/modules/agent/infrastructure/canned.js';

describe('isCartReadRequest', () => {
  test.each([
    'show my cart and total',
    'show cart',
    'what is in my cart',
    "what's in my cart?",
    'my cart total',
    'cart total please',
    'tell me what is in my cart',
    'list my cart items',
    'open my cart',
  ])('reads: %s', (text) => {
    expect(isCartReadRequest(text)).toBe(true);
  });

  test.each([
    'add milk to my cart',
    'add one 500 ml A2 milk pack',
    'remove A2 milk from my cart',
    'empty my cart',
    'place my order with cash on delivery',
    'checkout please',
    'cancel my order',
    'where is my order',
    'save my address flat 402 palm grove baner pune 411045',
    'any offers for my cart',
    'hi there',
  ])('not a cart read: %s', (text) => {
    expect(isCartReadRequest(text)).toBe(false);
  });
});
