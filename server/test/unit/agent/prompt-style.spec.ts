import {
  PROMPT_VERSION,
  SYSTEM_PROMPT,
} from '../../../src/modules/agent/infrastructure/prompts/system.base.v4.js';

describe('customer assistant prompt style (VX7-C)', () => {
  test('is v4 with friendly spoken-summary rules', () => {
    expect(PROMPT_VERSION).toBe('system.base.v4');
    expect(SYSTEM_PROMPT).toContain('friendly person speaking');
    expect(SYSTEM_PROMPT).toContain(
      'Never use markdown, tables, bullets, numbered lists, pipes or emoji',
    );
    expect(SYSTEM_PROMPT).toContain('whole rupees (never paise or symbols)');
    expect(SYSTEM_PROMPT).toContain('worth 55 rupees');
  });

  test('drops the v2 item-by-item price-dump instruction', () => {
    expect(SYSTEM_PROMPT).not.toContain('including the committed quantities and prices');
  });
});

describe('customer assistant prompt: no invisible writes (F-01, F-02, F-04)', () => {
  test('the assistant cannot change cart, addresses or tickets itself', () => {
    expect(SYSTEM_PROMPT).toContain(
      'You cannot change the cart, addresses or support tickets yourself.',
    );
    expect(SYSTEM_PROMPT).toContain('on-screen task or a prefilled screen');
    expect(SYSTEM_PROMPT).toContain(
      'Never say an item was added, removed, an address saved or a message sent unless a tool confirms a committed result.',
    );
  });

  test('address saving opens the prefilled screen instead of saving in the same turn', () => {
    expect(SYSTEM_PROMPT).not.toContain('save in that same turn');
    expect(SYSTEM_PROMPT).toContain('the customer checks it and taps Save');
  });

  test('no success example claims the assistant added an item itself', () => {
    expect(SYSTEM_PROMPT).not.toContain("I've added one A2 milk packet");
    expect(SYSTEM_PROMPT).not.toContain('Describe successful changes');
  });

  test('order, cancel and refund keep the card approval path', () => {
    expect(SYSTEM_PROMPT).toContain('The customer approves using the card');
  });
});
