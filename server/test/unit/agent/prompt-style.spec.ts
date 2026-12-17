import {
  PROMPT_VERSION,
  SYSTEM_PROMPT,
} from '../../../src/modules/agent/infrastructure/prompts/system.base.v3.js';

describe('customer assistant prompt style (VX7-C)', () => {
  test('is v3 with friendly spoken-summary rules', () => {
    expect(PROMPT_VERSION).toBe('system.base.v3');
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
