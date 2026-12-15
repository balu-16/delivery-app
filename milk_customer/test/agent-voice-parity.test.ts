/// <reference types="jest" />
import { agentStrings } from '../src/agent/strings';
import { agentTurnBlocker } from '../src/agent/turn-guard';
import { speechLocaleFor } from '../src/agent/voice';

const LOCALES = ['en', 'hi', 'te'] as const;

test('localized Milo greetings are real in all three locales, with fallbacks', () => {
  const en = agentStrings('en'), hi = agentStrings('hi'), te = agentStrings('te');
  expect(en.miloGreeting).toBe('Hey {name}, how are you? What can I do for you today?');
  expect(hi.miloGreeting).toContain('{name}');
  expect(te.miloGreeting).toContain('{name}');
  for (const t of [en, hi, te]) {
    expect(t.miloGreetingNoName).not.toContain('{name}');
    expect(t.voiceListening.length).toBeGreaterThan(0);
    expect(t.voiceSpeaking.length).toBeGreaterThan(0);
    expect(t.voiceWakeHint.length).toBeGreaterThan(0);
    expect(t.voiceBusy.length).toBeGreaterThan(0);
    expect(t.cartUpdatePending.length).toBeGreaterThan(0);
  }
  // The three greetings must actually differ (regression: locale was ignored).
  expect(new Set([en.miloGreeting, hi.miloGreeting, te.miloGreeting]).size).toBe(3);
  expect(new Set([en.miloGreetingNoName, hi.miloGreetingNoName, te.miloGreetingNoName]).size).toBe(3);
  // Region tags and casing resolve to the language dictionary; unknown -> en.
  expect(agentStrings('te-IN')).toBe(te);
  expect(agentStrings('HI')).toBe(hi);
  expect(agentStrings('fr')).toBe(en);
  expect(agentStrings(null)).toBe(en);
  expect(agentStrings(undefined)).toBe(en);
});

test('every locale dictionary has exactly the English keys, with no empty strings', () => {
  const keys = Object.keys(agentStrings('en')).sort();
  for (const locale of LOCALES) {
    const t = agentStrings(locale);
    expect(Object.keys(t).sort()).toEqual(keys);
    for (const value of Object.values(t)) expect(value.trim().length).toBeGreaterThan(0);
  }
});

test('speech locales map one-to-one with the agent locales', () => {
  expect(speechLocaleFor('en')).toBe('en-IN');
  expect(speechLocaleFor('hi')).toBe('hi-IN');
  expect(speechLocaleFor('te')).toBe('te-IN');
});

test('voice turns are blocked under exactly the conditions that block text turns', () => {
  const open = {
    text: 'track my order', streaming: false, busy: false, threadStatus: 'active',
    maxMessageChars: 2000, cardStorageReady: true, choiceStorageReady: true,
    pendingCardAction: false, pendingChoice: false,
  };
  expect(agentTurnBlocker(open)).toBeNull();
  expect(agentTurnBlocker({ ...open, threadStatus: 'archived' })).toBe('archived');
  expect(agentTurnBlocker({ ...open, streaming: true })).toBe('busy');
  expect(agentTurnBlocker({ ...open, busy: true })).toBe('busy');
  expect(agentTurnBlocker({ ...open, text: 'x'.repeat(2001) })).toBe('tooLong');
  expect(agentTurnBlocker({ ...open, cardStorageReady: false })).toBe('cartBusy');
  expect(agentTurnBlocker({ ...open, choiceStorageReady: false })).toBe('cartBusy');
  expect(agentTurnBlocker({ ...open, pendingCardAction: true })).toBe('cartBusy');
  expect(agentTurnBlocker({ ...open, pendingChoice: true })).toBe('cartBusy');
  // Archived wins over busy: an archived thread is terminal for both paths.
  expect(agentTurnBlocker({ ...open, threadStatus: 'archived', streaming: true })).toBe('archived');
});
