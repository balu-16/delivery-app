import { describe, expect, it } from 'vitest'
import {
  FLAG_SETTINGS, GROUP_TITLES, PAIRS, SETTINGS, SPECIAL_EDITOR_KEYS, UNEXPOSED_CONFIG_KEYS,
  INTEGER_RANGES, allExposedConfigKeys, displaySettingValue, formatPaiseToRupees,
  parseMoneyToPaise, parseSettingInput,
  type ConfigSetting,
} from './configRegistry'

const byKey = (key: string): ConfigSetting => {
  const found = SETTINGS.find((s) => s.key === key)
  if (!found) throw new Error(`no setting ${key}`)
  return found
}

describe('typed config registry structure', () => {
  it('exposes unique keys in known groups with label/hint/effect on every control', () => {
    const keys = SETTINGS.map((s) => s.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const s of SETTINGS) {
      expect(GROUP_TITLES).toContain(s.group)
      expect(s.label.length).toBeGreaterThan(0)
      expect(s.hint.length).toBeGreaterThan(0)
      expect(s.effect).toBeTruthy()
      if (s.kind === 'enum') expect(s.options?.length).toBeGreaterThan(1)
      if (s.kind === 'money') expect(s.key).toMatch(/paise$/i)
    }
  })

  it('keeps paired keys disjoint from singles and from each other', () => {
    const single = new Set(SETTINGS.map((s) => s.key))
    const paired = PAIRS.flatMap((p) => p.items.map((i) => i.key))
    expect(new Set(paired).size).toBe(paired.length)
    for (const key of paired) expect(single.has(key)).toBe(false)
    for (const pair of PAIRS) {
      expect(pair.items.length).toBe(2)
      expect(pair.items[0]!.group).toBe(pair.items[1]!.group)
      expect(pair.items[0]!.kind).toBe(pair.kind)
    }
  })

  it('documents every unexposed server key with a consumer and a decision, without overlap', () => {
    const exposed = new Set(allExposedConfigKeys())
    const seen = new Set<string>()
    for (const entry of UNEXPOSED_CONFIG_KEYS) {
      expect(exposed.has(entry.key)).toBe(false)
      expect(seen.has(entry.key)).toBe(false)
      seen.add(entry.key)
      expect(entry.consumer.length).toBeGreaterThan(0)
      expect(entry.decision.length).toBeGreaterThan(0)
    }
    // retired subscription keys stay compatibility-only and never portal-editable
    expect(exposed.has('subscriptions_enabled')).toBe(false)
    expect(exposed.has('agent_trusted_mode_enabled')).toBe(false)
    expect(SPECIAL_EDITOR_KEYS).toEqual(['deliveryFeeSlabs', 'feeTaxRules'])
  })

  it('every flag is live and the retired subscription flag is not offered', () => {
    const keys = FLAG_SETTINGS.map((f) => f.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).not.toContain('subscriptions_enabled')
    expect(keys).toContain('online_payments_enabled')
    expect(keys).toContain('auto_substitution')
    expect(keys).toContain('reinstate_expired_orders')
  })

  it('every integer setting has a mirrored server range', () => {
    for (const s of SETTINGS) {
      if (s.kind === 'integer' || s.kind === 'codEligibility') expect(INTEGER_RANGES[s.key], s.key).toBeTruthy()
    }
    for (const pair of PAIRS) {
      if (pair.kind === 'integer') for (const item of pair.items) expect(INTEGER_RANGES[item.key], item.key).toBeTruthy()
    }
  })
})

describe('exact paise money inputs', () => {
  it('converts decimal strings to integer paise with no float math', () => {
    expect(parseMoneyToPaise('10')).toBe('1000')
    expect(parseMoneyToPaise('10.5')).toBe('1050')
    expect(parseMoneyToPaise('10.55')).toBe('1055')
    expect(parseMoneyToPaise('0.01')).toBe('1')
    expect(parseMoneyToPaise('0')).toBe('0')
    expect(parseMoneyToPaise('0.00')).toBe('0')
    expect(parseMoneyToPaise('92233720368547758.07')).toBe('9223372036854775807')
    expect(parseMoneyToPaise('123456789012345.67')).toBe('12345678901234567')
  })

  it('rejects malformed or overflowing amounts', () => {
    for (const bad of ['', 'abc', '10.555', '1,000', '-5', '.5', '5.', '92233720368547758.08']) {
      expect(() => parseMoneyToPaise(bad), bad).toThrow()
    }
  })

  it('round-trips rupees display through paise for every money setting kind', () => {
    for (const paise of ['0', '1', '99', '100', '1050', '64950', '9223372036854775807']) {
      expect(parseMoneyToPaise(formatPaiseToRupees(paise))).toBe(paise)
    }
    expect(formatPaiseToRupees('64950')).toBe('649.50')
    expect(displaySettingValue('64950', 'money')).toBe('649.50')
    expect(displaySettingValue('5', 'money')).toBe('0.05')
  })

  it('requires a positive referral reward but allows zero assistant cap', () => {
    expect(() => parseSettingInput(byKey('referralRewardPaise'), '0.00')).toThrow('greater than zero')
    expect(parseSettingInput(byKey('referralRewardPaise'), '0.01')).toBe('1')
    expect(parseSettingInput(byKey('agent_max_order_value_paise'), '0')).toBe('0')
  })
})

describe('per-kind parsing and server ranges', () => {
  it('integer ranges mirror the server (expiry months, rating stars, promo cap)', () => {
    expect(parseSettingInput(byKey('referralCreditExpiryMonths'), '12')).toBe(12)
    expect(() => parseSettingInput(byKey('referralCreditExpiryMonths'), '13')).toThrow('between 1 and 12')
    expect(() => parseSettingInput(byKey('referralCreditExpiryMonths'), '0')).toThrow('between 1 and 12')
    expect(() => parseSettingInput(byKey('lowRatingThreshold'), '6')).toThrow('between 1 and 5')
    expect(() => parseSettingInput(byKey('promoSpendCapBps'), '10001')).toThrow('between 0 and 10000')
    expect(() => parseSettingInput(byKey('maxCartLines'), '1.5')).toThrow('whole number')
    expect(() => parseSettingInput(byKey('maxCartLines'), '-3')).toThrow('whole number')
  })

  it('decimal settings enforce their server bounds (rider continuous hours, zone area)', () => {
    expect(parseSettingInput(byKey('riderMaxContinuousHours'), '12.5')).toBe(12.5)
    expect(() => parseSettingInput(byKey('riderMaxContinuousHours'), '0.5')).toThrow('between 1 and 24')
    expect(() => parseSettingInput(byKey('riderMaxContinuousHours'), '25')).toThrow('between 1 and 24')
    const zoneMin = PAIRS.flatMap((p) => p.items).find((i) => i.key === 'zoneMinAreaM2')!
    expect(() => parseSettingInput(zoneMin, '0')).toThrow('greater than zero')
    expect(parseSettingInput(zoneMin, '1.5')).toBe(1.5)
  })

  it('text settings accept version strings the server accepts (letters, dots, dashes)', () => {
    expect(parseSettingInput(byKey('termsVersion'), 'v2.1-final')).toBe('v2.1-final')
    expect(parseSettingInput(byKey('privacyVersion'), '2026-01')).toBe('2026-01')
    expect(() => parseSettingInput(byKey('termsVersion'), '   ')).toThrow('between 1 and 40')
    expect(() => parseSettingInput(byKey('termsVersion'), 'x'.repeat(41))).toThrow('between 1 and 40')
    expect(displaySettingValue('v2.1-final', 'text')).toBe('v2.1-final')
  })

  it('quiet-hours times convert to India-time minutes and reject invalid clocks', () => {
    expect(parseSettingInput(byKey('notificationQuietHoursStart'), '21:00')).toBe(1260)
    expect(parseSettingInput(byKey('notificationQuietHoursEnd'), '08:00')).toBe(480)
    expect(displaySettingValue(480, 'time')).toBe('08:00')
    expect(displaySettingValue(0, 'time')).toBe('00:00')
    for (const bad of ['24:00', '9:00', '12:60', 'noon']) {
      expect(() => parseSettingInput(byKey('notificationQuietHoursStart'), bad), bad).toThrow('valid time')
    }
  })

  it('document lists enforce count, length and uniqueness like the server', () => {
    expect(parseSettingInput(byKey('requiredRiderDocuments'), 'licence, vehicle_rc')).toEqual(['licence', 'vehicle_rc'])
    expect(() => parseSettingInput(byKey('requiredRiderDocuments'), 'licence, licence')).toThrow('only once')
    expect(() => parseSettingInput(byKey('requiredRiderDocuments'), '')).toThrow('between 1 and 32')
    expect(() => parseSettingInput(byKey('requiredRiderDocuments'), Array.from({ length: 33 }, (_, i) => `doc${i}`).join(','))).toThrow('between 1 and 32')
    expect(displaySettingValue(['licence', 'vehicle_rc'], 'stringList')).toBe('licence, vehicle_rc')
  })

  it('numeric lists enforce per-key item bounds (GST bps, widening steps)', () => {
    expect(parseSettingInput(byKey('catalogAllowedGstBps'), '0, 500, 1800')).toEqual([0, 500, 1800])
    expect(() => parseSettingInput(byKey('catalogAllowedGstBps'), '10001')).toThrow('between 0 and 10000')
    expect(() => parseSettingInput(byKey('dispatchRadiusWideningStepsM'), '0')).toThrow('between 1 and 100000')
    expect(() => parseSettingInput(byKey('dispatchRadiusWideningStepsM'), Array.from({ length: 21 }, () => '100').join(','))).toThrow('at most 20')
    expect(() => parseSettingInput(byKey('catalogAllowedGstBps'), '5.5')).toThrow('whole numbers')
  })

  it('codEligibility parses its inner completed-prepaid-orders count', () => {
    expect(parseSettingInput(byKey('codEligibility'), '3')).toBe(3)
    expect(() => parseSettingInput(byKey('codEligibility'), '1001')).toThrow('between 0 and 1000')
    expect(displaySettingValue({ minCompletedPrepaidOrders: 4 }, 'codEligibility')).toBe('4')
  })
})

describe('paired-range validation', () => {
  const pairByFirstKey = (key: string) => {
    const pair = PAIRS.find((p) => p.items[0].key === key)
    if (!pair) throw new Error(`no pair ${key}`)
    return pair
  }

  it('order min/max compares exact paise as BigInt', () => {
    const pair = pairByFirstKey('minOrderPaise')
    expect(pair.validate('1000', '10000')).toBeNull()
    expect(pair.validate('10000', '10000')).toBeNull()
    expect(pair.validate('10001', '10000')).toBe('The minimum cannot be greater than the maximum order.')
  })

  it('payment window must not outlive the reservation TTL', () => {
    const pair = pairByFirstKey('paymentWindowSeconds')
    expect(pair.validate(900, 900)).toBeNull()
    expect(pair.validate(901, 900)).toBe('The payment window must not outlive the reservation TTL.')
  })

  it('ETA, zone, support SLA and rating pairs reject inverted ranges', () => {
    expect(pairByFirstKey('etaMinMinutes').validate(10, 60)).toBeNull()
    expect(pairByFirstKey('etaMinMinutes').validate(61, 60)).toBe('The minimum ETA cannot exceed the maximum ETA.')
    expect(pairByFirstKey('zoneMinAreaM2').validate(1, 2)).toBeNull()
    expect(pairByFirstKey('zoneMinAreaM2').validate(3, 2)).toBe('The minimum zone area cannot exceed the maximum zone area.')
    expect(pairByFirstKey('supportFirstResponseSlaHours').validate(4, 24)).toBeNull()
    expect(pairByFirstKey('supportFirstResponseSlaHours').validate(25, 24)).toBe('The first response target cannot be later than the resolution target.')
    expect(pairByFirstKey('ratingEditHours').validate(24, 168)).toBeNull()
    expect(pairByFirstKey('ratingEditHours').validate(169, 168)).toBe('The edit window cannot exceed the rating window.')
  })

  it('parsing a pair through parseSettingInput then validating catches inverted input end-to-end', () => {
    const pair = pairByFirstKey('minOrderPaise')
    const a = parseSettingInput(pair.items[0], '200.00') as string
    const b = parseSettingInput(pair.items[1], '100.00') as string
    expect(pair.validate(a, b)).toBe('The minimum cannot be greater than the maximum order.')
  })
})
