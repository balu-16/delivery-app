// ── Typed portal configuration registry ─────────────────────────────────────
// Single source of truth for every admin-editable business setting: server
// key, business group, control kind, units and the workflow it affects.
// Mirrors the server ConfigValues schema (server app-config contracts +
// config-service definitions). The Settings / OperationalSettings pages are
// thin renderers over this registry; all parsing, exact-money conversion and
// range validation lives here so it can be unit-tested per key.

export type ConfigKind =
  | 'money'
  | 'integer'
  | 'number'
  | 'time'
  | 'boolean'
  | 'enum'
  | 'text'
  | 'stringList'
  | 'numberList'
  | 'codEligibility'

export interface ConfigSetting {
  key: string
  group: string
  label: string
  hint: string
  kind: ConfigKind
  units?: string
  effect?: string
  options?: string[]
}

export const GROUP_TITLES = [
  'Checkout and fees',
  'Catalog and store operations',
  'Dispatch and rider policies',
  'Support and communications',
  'Referrals',
] as const

export const SETTINGS: ConfigSetting[] = [
  // ── Checkout and fees ──
  { key: 'maxCodPaise', group: 'Checkout and fees', label: 'Cash on delivery limit', hint: 'Maximum cash due on one order', kind: 'money', units: '₹', effect: 'Checkout' },
  { key: 'freeDeliveryThresholdPaise', group: 'Checkout and fees', label: 'Free delivery from', hint: 'Qualifying order value', kind: 'money', units: '₹', effect: 'Checkout' },
  { key: 'handlingFeePaise', group: 'Checkout and fees', label: 'Handling fee', hint: 'Fee applied to an order', kind: 'money', units: '₹', effect: 'Checkout' },
  { key: 'smallCartThresholdPaise', group: 'Checkout and fees', label: 'Small order threshold', hint: 'Orders below this value may have a small-order fee', kind: 'money', units: '₹', effect: 'Checkout' },
  { key: 'smallCartFeePaise', group: 'Checkout and fees', label: 'Small order fee', hint: 'Fee below the small order threshold', kind: 'money', units: '₹', effect: 'Checkout' },
  { key: 'surgeFeePaise', group: 'Checkout and fees', label: 'Surge fee', hint: 'Extra fee applied only while surge pricing is enabled', kind: 'money', units: '₹', effect: 'Checkout' },
  { key: 'catalogMaxPerOrder', group: 'Checkout and fees', label: 'Maximum quantity per product', hint: 'Maximum units of one product in a cart', kind: 'integer', units: 'units', effect: 'Cart' },
  { key: 'maxCartLines', group: 'Checkout and fees', label: 'Maximum different cart items', hint: 'Maximum number of products in a cart', kind: 'integer', units: 'items', effect: 'Cart' },
  { key: 'codEligibility', group: 'Checkout and fees', label: 'COD eligibility: completed prepaid orders', hint: 'Customers need this many completed orders before cash on delivery', kind: 'codEligibility', units: 'orders', effect: 'Checkout' },
  { key: 'refundDestinationPolicy', group: 'Checkout and fees', label: 'Refund destination', hint: 'Where refunds go after cancellation', kind: 'enum', effect: 'Payments', options: ['original', 'original_then_wallet', 'wallet'] },
  { key: 'promoSpendCapBps', group: 'Checkout and fees', label: 'Promo spend cap', hint: 'Maximum share of an order payable with promo credit', kind: 'integer', units: 'bps', effect: 'Checkout' },
  // ── Catalog and store operations ──
  { key: 'catalogAllowedGstBps', group: 'Catalog and store operations', label: 'Allowed GST rates', hint: 'Comma-separated tax rates in basis points', kind: 'numberList', units: 'bps', effect: 'Catalog' },
  { key: 'catalogPriceApprovalCount', group: 'Catalog and store operations', label: 'Import rows needing approval', hint: 'Imports with more rows than this wait for approval', kind: 'integer', effect: 'Catalog import' },
  { key: 'catalogPriceApprovalPercent', group: 'Catalog and store operations', label: 'Price change percentage', hint: 'Percent per change that triggers review', kind: 'integer', units: '%', effect: 'Catalog' },
  { key: 'catalogImportMaxBytes', group: 'Catalog and store operations', label: 'Import file size limit', hint: 'Maximum bytes per import file', kind: 'integer', units: 'bytes', effect: 'Catalog import' },
  { key: 'catalogImportMaxRows', group: 'Catalog and store operations', label: 'Import row limit', hint: 'Maximum rows per import file', kind: 'integer', units: 'rows', effect: 'Catalog import' },
  { key: 'catalogImportBatchSize', group: 'Catalog and store operations', label: 'Import batch size', hint: 'Rows processed per batch', kind: 'integer', units: 'rows', effect: 'Catalog import' },
  { key: 'catalogSuggestCacheSeconds', group: 'Catalog and store operations', label: 'Search suggestion cache', hint: 'Seconds suggestions are cached', kind: 'integer', units: 'seconds', effect: 'Catalog' },
  { key: 'inventoryAdjustmentApprovalUnits', group: 'Catalog and store operations', label: 'Stock adjustments needing approval', hint: 'Adjustments above this many units need approval', kind: 'integer', units: 'units', effect: 'Inventory' },
  { key: 'pickingSlaMinutes', group: 'Catalog and store operations', label: 'Picking SLA', hint: 'Minutes to pick an order', kind: 'integer', units: 'minutes', effect: 'Warehouse' },
  { key: 'maxActivePickTasksPerPicker', group: 'Catalog and store operations', label: 'Active pick tasks per picker', hint: 'Parallel picks per picker', kind: 'integer', effect: 'Warehouse' },
  { key: 'handoverMaxAttempts', group: 'Catalog and store operations', label: 'Handover attempts', hint: 'Maximum handover attempts with a delivery partner', kind: 'integer', effect: 'Fulfilment' },
  { key: 'handoverLockoutSeconds', group: 'Catalog and store operations', label: 'Handover lockout', hint: 'Seconds before another attempt is allowed', kind: 'integer', units: 'seconds', effect: 'Fulfilment' },
  { key: 'catalogLowStockThreshold', group: 'Catalog and store operations', label: 'Low-stock alert', hint: 'Available units at which stock is considered low', kind: 'integer', units: 'units', effect: 'Inventory' },
  { key: 'inventoryExpirySoonDays', group: 'Catalog and store operations', label: 'Expiry warning', hint: 'Days before a product expires', kind: 'integer', units: 'days', effect: 'Inventory' },
  { key: 'storeBacklogPauseThreshold', group: 'Catalog and store operations', label: 'Backlog pause threshold', hint: 'Pending orders that pause new orders for a store', kind: 'integer', effect: 'Store' },
  { key: 'storeNoRidersPauseMinutes', group: 'Catalog and store operations', label: 'No-rider pause after', hint: 'Minutes without a rider before pausing a store', kind: 'integer', units: 'minutes', effect: 'Store' },
  { key: 'maxPauseLengthDays', group: 'Catalog and store operations', label: 'Maximum store pause', hint: 'Longest pause a store can take', kind: 'integer', units: 'days', effect: 'Store' },
  // ── Dispatch and rider policies ──
  { key: 'requiredRiderDocuments', group: 'Dispatch and rider policies', label: 'Required rider documents', hint: 'Comma-separated document types', kind: 'stringList', effect: 'Onboarding' },
  { key: 'dispatchTrigger', group: 'Dispatch and rider policies', label: 'Dispatch trigger', hint: 'When delivery offers start', kind: 'enum', effect: 'Dispatch', options: ['ON_PICK_START', 'ON_PACKED'] },
  { key: 'dispatchRadiusM', group: 'Dispatch and rider policies', label: 'Initial dispatch radius', hint: 'Search radius in metres', kind: 'integer', units: 'm', effect: 'Dispatch' },
  { key: 'dispatchRadiusWideningStepsM', group: 'Dispatch and rider policies', label: 'Radius widening steps', hint: 'Comma-separated widening steps in metres', kind: 'numberList', units: 'm', effect: 'Dispatch' },
  { key: 'dispatchMaxAttempts', group: 'Dispatch and rider policies', label: 'Dispatch attempts', hint: 'Maximum offers before alerting', kind: 'integer', effect: 'Dispatch' },
  { key: 'dispatchAutoCancelMinutes', group: 'Dispatch and rider policies', label: 'Auto-cancel after', hint: 'Minutes before an undelivered dispatch cancels', kind: 'integer', units: 'minutes', effect: 'Dispatch' },
  { key: 'dispatchNoRiderAlertAfterAttempts', group: 'Dispatch and rider policies', label: 'No-rider alert after attempts', hint: 'Failed offers before alerting operations', kind: 'integer', effect: 'Dispatch' },
  { key: 'offerTimeoutSeconds', group: 'Dispatch and rider policies', label: 'Offer response time', hint: 'Seconds to accept a delivery offer', kind: 'integer', units: 'seconds', effect: 'Dispatch' },
  { key: 'offerDeclineCooldownSeconds', group: 'Dispatch and rider policies', label: 'Decline cooldown', hint: 'Seconds before a rider sees the order again', kind: 'integer', units: 'seconds', effect: 'Dispatch' },
  { key: 'riderMaxConcurrentTasks', group: 'Dispatch and rider policies', label: 'Maximum active deliveries', hint: 'Maximum assignments per delivery partner', kind: 'integer', effect: 'Rider app' },
  { key: 'riderStaleLocationSeconds', group: 'Dispatch and rider policies', label: 'Stale location after', hint: 'Seconds before a location is stale', kind: 'integer', units: 'seconds', effect: 'Dispatch' },
  { key: 'riderHeartbeatStaleSeconds', group: 'Dispatch and rider policies', label: 'Stale heartbeat after', hint: 'Seconds before a heartbeat is stale', kind: 'integer', units: 'seconds', effect: 'Dispatch' },
  { key: 'riderRedispatchMinutes', group: 'Dispatch and rider policies', label: 'Redispatch after', hint: 'Minutes before a stale dispatch is redone', kind: 'integer', units: 'minutes', effect: 'Dispatch' },
  { key: 'riderInactivityOfflineMinutes', group: 'Dispatch and rider policies', label: 'Inactivity before offline', hint: 'Minutes idle before going offline', kind: 'integer', units: 'minutes', effect: 'Rider app' },
  { key: 'riderMaxContinuousHours', group: 'Dispatch and rider policies', label: 'Maximum continuous hours', hint: 'Hours before a rider must rest', kind: 'number', units: 'hours', effect: 'Rider app' },
  { key: 'geofenceThresholdMetres', group: 'Dispatch and rider policies', label: 'Delivery geofence', hint: 'Metres from the address that count as arrived', kind: 'integer', units: 'm', effect: 'Delivery' },
  { key: 'deliveryCodeMaxAttempts', group: 'Dispatch and rider policies', label: 'Delivery code attempts', hint: 'Wrong codes allowed before lockout', kind: 'integer', effect: 'Delivery' },
  { key: 'deliveryCodeLockoutSeconds', group: 'Dispatch and rider policies', label: 'Delivery code lockout', hint: 'Seconds a delivery code locks after too many tries', kind: 'integer', units: 'seconds', effect: 'Delivery' },
  { key: 'deliveryFailureWaitSeconds', group: 'Dispatch and rider policies', label: 'Unavailable customer wait', hint: 'Required waiting time in seconds', kind: 'integer', units: 'seconds', effect: 'Delivery' },
  { key: 'deliveryFailureMinContactAttempts', group: 'Dispatch and rider policies', label: 'Minimum contact attempts', hint: 'Attempts before recording customer unavailable', kind: 'integer', effect: 'Delivery' },
  { key: 'cashInHandLimitPaise', group: 'Dispatch and rider policies', label: 'Cash-in-hand limit', hint: 'New cash assignments are restricted at the limit', kind: 'money', units: '₹', effect: 'Payments' },
  { key: 'earningsBasePaise', group: 'Dispatch and rider policies', label: 'Base delivery pay', hint: 'Base earning for a completed delivery', kind: 'money', units: '₹', effect: 'Payouts' },
  { key: 'earningsPerKmPaise', group: 'Dispatch and rider policies', label: 'Distance pay per kilometre', hint: 'Additional distance earning', kind: 'money', units: '₹', effect: 'Payouts' },
  { key: 'detentionFreeMinutes', group: 'Dispatch and rider policies', label: 'Free waiting time', hint: 'Minutes before waiting pay starts', kind: 'integer', units: 'minutes', effect: 'Payouts' },
  { key: 'detentionPerMinutePaise', group: 'Dispatch and rider policies', label: 'Waiting pay per minute', hint: 'Pay for eligible extra waiting', kind: 'money', units: '₹', effect: 'Payouts' },
  { key: 'termsVersion', group: 'Dispatch and rider policies', label: 'Terms version', hint: 'Current customer terms version', kind: 'text', effect: 'Legal' },
  { key: 'privacyVersion', group: 'Dispatch and rider policies', label: 'Privacy version', hint: 'Current customer privacy version', kind: 'text', effect: 'Legal' },
  // ── Support and communications ──
  { key: 'supportTicketCreationLimitPerHour', group: 'Support and communications', label: 'Support tickets per hour', hint: 'Maximum tickets one customer can open per hour', kind: 'integer', effect: 'Support' },
  { key: 'supportMessageMaxLength', group: 'Support and communications', label: 'Support message length', hint: 'Maximum characters per message', kind: 'integer', effect: 'Support' },
  { key: 'ratingAggregateMinimumCount', group: 'Support and communications', label: 'Minimum ratings to publish', hint: 'Ratings needed before an average is shown', kind: 'integer', effect: 'Ratings' },
  { key: 'lowRatingThreshold', group: 'Support and communications', label: 'Low rating threshold', hint: 'Stars at or below this trigger review', kind: 'integer', units: 'stars', effect: 'Ratings' },
  { key: 'supportDirectRefundLimitPaise', group: 'Support and communications', label: 'Direct refund limit', hint: 'Per-request refund agents can issue directly', kind: 'money', units: '₹', effect: 'Support' },
  { key: 'supportDailyRefundLimitPaise', group: 'Support and communications', label: 'Daily refund limit', hint: 'Per-agent direct refund total per day', kind: 'money', units: '₹', effect: 'Support' },
  { key: 'supportReopenDays', group: 'Support and communications', label: 'Reopen support requests', hint: 'Days after closing a request', kind: 'integer', units: 'days', effect: 'Support' },
  { key: 'reportExportMaxRows', group: 'Support and communications', label: 'Report export rows', hint: 'Maximum rows in one report export', kind: 'integer', units: 'rows', effect: 'Reports' },
  { key: 'reportExportMaxBytes', group: 'Support and communications', label: 'Report export size', hint: 'Maximum bytes in one report export', kind: 'integer', units: 'bytes', effect: 'Reports' },
  { key: 'reportExportTimeoutSeconds', group: 'Support and communications', label: 'Report export timeout', hint: 'Seconds before an export times out', kind: 'integer', units: 'seconds', effect: 'Reports' },
  { key: 'reportExportRetentionDays', group: 'Support and communications', label: 'Report retention', hint: 'Days generated reports are kept', kind: 'integer', units: 'days', effect: 'Reports' },
  { key: 'reportDownloadTtlSeconds', group: 'Support and communications', label: 'Report download link lifetime', hint: 'Seconds a download link stays valid', kind: 'integer', units: 'seconds', effect: 'Reports' },
  { key: 'notificationRetentionDays', group: 'Support and communications', label: 'Notification retention', hint: 'Days notifications are kept', kind: 'integer', units: 'days', effect: 'Notifications' },
  { key: 'notificationQuietHoursStart', group: 'Support and communications', label: 'Quiet hours start', hint: 'India time; promotional notifications wait until quiet hours end', kind: 'time', effect: 'Notifications' },
  { key: 'notificationQuietHoursEnd', group: 'Support and communications', label: 'Quiet hours end', hint: 'India time', kind: 'time', effect: 'Notifications' },
  { key: 'agent_proactive_nudges_enabled', group: 'Support and communications', label: 'Reorder reminders', hint: 'Reminders are sent only to customers who opt in', kind: 'boolean', effect: 'Assistant' },
  { key: 'agent_nudge_max_per_week', group: 'Support and communications', label: 'Maximum reminders per week', hint: 'Limit per opted-in customer', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_max_tool_calls_per_turn', group: 'Support and communications', label: 'Assistant tool calls per turn', hint: 'Maximum tool calls in one assistant turn', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_max_steps_per_run', group: 'Support and communications', label: 'Assistant steps per run', hint: 'Maximum steps in one assistant run', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_daily_turn_limit_per_user', group: 'Support and communications', label: 'Assistant messages per day', hint: 'Maximum per customer', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_daily_token_budget_per_user', group: 'Support and communications', label: 'Assistant token budget per day', hint: 'Maximum tokens per customer per day', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_daily_screen_steps_per_user', group: 'Support and communications', label: 'Milo on-screen steps per day', hint: 'Maximum screen-agent steps per customer per day', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_screen_image_mode', group: 'Support and communications', label: 'Milo screenshots', hint: 'off = only element labels leave the phone; primary_only = screenshots go to the primary AI model', kind: 'enum', effect: 'Assistant', options: ['off', 'primary_only'] },
  { key: 'agent_max_order_value_paise', group: 'Support and communications', label: 'Assistant order value cap', hint: 'Largest order the assistant may place', kind: 'money', units: '₹', effect: 'Assistant' },
  { key: 'agent_max_qty_per_line', group: 'Support and communications', label: 'Assistant quantity cap', hint: 'Maximum quantity per line the assistant may order', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_history_max_tokens', group: 'Support and communications', label: 'Assistant history size', hint: 'Maximum tokens of history kept per thread', kind: 'integer', effect: 'Assistant' },
  { key: 'agent_thread_retention_days', group: 'Support and communications', label: 'Assistant thread retention', hint: 'Days assistant threads are kept', kind: 'integer', units: 'days', effect: 'Assistant' },
  { key: 'agent_confirm_ttl_seconds', group: 'Support and communications', label: 'Assistant confirmation lifetime', hint: 'Seconds an order confirmation stays valid', kind: 'integer', units: 'seconds', effect: 'Assistant' },
  // ── Referrals ──
  { key: 'referralIssuanceEnabled', group: 'Referrals', label: 'Referral issuance', hint: 'Allow new referral invites and claims (recorded claims still replay)', kind: 'boolean', effect: 'Referrals' },
  { key: 'referralRewardPaise', group: 'Referrals', label: 'Referral reward', hint: 'Promo credit granted per verified referral', kind: 'money', units: '₹', effect: 'Referrals' },
  { key: 'referralCreditExpiryMonths', group: 'Referrals', label: 'Referral credit expiry', hint: 'Calendar months the reward stays valid, India time', kind: 'integer', units: 'months', effect: 'Referrals' },
]

export interface ConfigPair {
  items: [ConfigSetting, ConfigSetting]
  kind: ConfigKind
  validate: (a: string | number, b: string | number) => string | null
}

// Paired ranges are always saved together via one batch write so the combined
// server schema is validated atomically and a bad pair writes nothing.
export const PAIRS: ConfigPair[] = [
  {
    items: [
      { key: 'minOrderPaise', group: 'Checkout and fees', label: 'Minimum order', hint: 'Smallest permitted order value', kind: 'money' },
      { key: 'maxOrderPaise', group: 'Checkout and fees', label: 'Maximum order', hint: 'Largest permitted order value', kind: 'money' },
    ],
    kind: 'money',
    validate: (a, b) => (typeof a === 'string' && typeof b === 'string' && BigInt(a) > BigInt(b) ? 'The minimum cannot be greater than the maximum order.' : null),
  },
  {
    items: [
      { key: 'paymentWindowSeconds', group: 'Checkout and fees', label: 'Payment window', hint: 'Seconds to complete an online payment; must not outlive the reservation TTL', kind: 'integer' },
      { key: 'inventoryReservationTtlSeconds', group: 'Checkout and fees', label: 'Reservation TTL', hint: 'Seconds stock stays reserved after checkout', kind: 'integer' },
    ],
    kind: 'integer',
    validate: (a, b) => (typeof a === 'number' && typeof b === 'number' && a > b ? 'The payment window must not outlive the reservation TTL.' : null),
  },
  {
    items: [
      { key: 'etaMinMinutes', group: 'Dispatch and rider policies', label: 'Minimum ETA', hint: 'Shortest promised delivery window', kind: 'integer' },
      { key: 'etaMaxMinutes', group: 'Dispatch and rider policies', label: 'Maximum ETA', hint: 'Longest promised delivery window', kind: 'integer' },
    ],
    kind: 'integer',
    validate: (a, b) => (typeof a === 'number' && typeof b === 'number' && a > b ? 'The minimum ETA cannot exceed the maximum ETA.' : null),
  },
  {
    items: [
      { key: 'zoneMinAreaM2', group: 'Dispatch and rider policies', label: 'Minimum zone area', hint: 'Smallest delivery zone area in square metres', kind: 'number' },
      { key: 'zoneMaxAreaM2', group: 'Dispatch and rider policies', label: 'Maximum zone area', hint: 'Largest delivery zone area in square metres', kind: 'number' },
    ],
    kind: 'number',
    validate: (a, b) => (typeof a === 'number' && typeof b === 'number' && a > b ? 'The minimum zone area cannot exceed the maximum zone area.' : null),
  },
  {
    items: [
      { key: 'supportFirstResponseSlaHours', group: 'Support and communications', label: 'First support response target', hint: 'Hours after a request is submitted', kind: 'integer' },
      { key: 'supportResolutionSlaHours', group: 'Support and communications', label: 'Support resolution target', hint: 'Hours to resolve a request', kind: 'integer' },
    ],
    kind: 'integer',
    validate: (a, b) => (typeof a === 'number' && typeof b === 'number' && a > b ? 'The first response target cannot be later than the resolution target.' : null),
  },
  {
    items: [
      { key: 'ratingEditHours', group: 'Support and communications', label: 'Rating edit window', hint: 'Hours a rating can be edited; must not exceed the rating window', kind: 'integer' },
      { key: 'ratingWindowHours', group: 'Support and communications', label: 'Rating window', hint: 'Hours a rating can be given at all', kind: 'integer' },
    ],
    kind: 'integer',
    validate: (a, b) => (typeof a === 'number' && typeof b === 'number' && a > b ? 'The edit window cannot exceed the rating window.' : null),
  },
]

/** Keys with dedicated structured editors (fee slabs / fee tax rules). */
export const SPECIAL_EDITOR_KEYS = ['deliveryFeeSlabs', 'feeTaxRules'] as const

/** Live feature flags (Settings → Feature flags). Retired flags stay hidden. */
export interface FlagSetting {
  key: string
  label: string
  hint: string
}

export const FLAG_SETTINGS: FlagSetting[] = [
  { key: 'cod_enabled', label: 'Cash on delivery', hint: 'COD payment option across storefront flows' },
  { key: 'online_payments_enabled', label: 'Online payments', hint: 'Cards and UPI at checkout, when the payment provider is configured.' },
  { key: 'wallet_enabled', label: 'Wallet payments', hint: 'Allow customers to use their existing wallet balance. Top-ups are unavailable.' },
  { key: 'customer_location_required', label: 'Require customer location for orders', hint: 'When off, delivery eligibility uses the address PIN code. When on, the customer must confirm a location before ordering.' },
  { key: 'surge_enabled', label: 'Surge pricing', hint: 'Apply the configured surge fee to checkout and delivery estimates.' },
  { key: 'agent_enabled', label: 'Customer assistant', hint: 'Allow the assistant when its server, worker and model are configured.' },
  { key: 'auto_substitution', label: 'Automatic substitution', hint: 'Stores may replace an unavailable item with the closest match.' },
  { key: 'reinstate_expired_orders', label: 'Reinstate expired orders', hint: 'Allow unpaid or expired orders to be re-queued for checkout.' },
]

/**
 * Coverage decisions for server-schema keys that are intentionally NOT
 * exposed in the portal (customize2.md §D: document the consumer and decide
 * exposure). Compatibility-only keys stay writable for existing callers;
 * retired features must not be reactivatable from the portal.
 */
export interface UnexposedConfigKey {
  key: string
  consumer: string
  decision: string
}

export const UNEXPOSED_CONFIG_KEYS: UnexposedConfigKey[] = [
  { key: 'subscriptionCutoffTime', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionGenerationTime', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionGraceRetryTime', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionGraceDeadlineTime', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionPickLeadMinutes', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionDispatchLeadMinutes', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionMaxPauseDays', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionFailurePauseThreshold', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionPriceIncreaseAlertBps', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'subscriptionExtendOnHoliday', consumer: 'Retired subscription scheduler', decision: 'Compatibility only; retired feature' },
  { key: 'agent_trusted_mode_enabled', consumer: 'Assistant trust safeguard (literal false)', decision: 'Never expose; enabling is rejected by the schema' },
  { key: 'walletLowBalanceThresholdPaise', consumer: 'Customer wallet screen (top-ups retired)', decision: 'Not exposed while top-ups are unavailable' },
  { key: 'topupMinPaise', consumer: 'Wallet top-up flow (unavailable)', decision: 'Not exposed while top-ups are unavailable' },
  { key: 'topupMaxPaise', consumer: 'Wallet top-up flow (unavailable)', decision: 'Not exposed while top-ups are unavailable' },
  { key: 'topupMonthlyCapPaise', consumer: 'Wallet top-up flow (unavailable)', decision: 'Not exposed while top-ups are unavailable' },
  { key: 'cartRetentionDays', consumer: 'Cart cleanup worker', decision: 'Retention safeguard; operator configuration' },
  { key: 'couponValidationAttemptsPerWindow', consumer: 'Coupon validation rate limit', decision: 'Anti-abuse tuning; operator configuration' },
  { key: 'addressMaxPerUser', consumer: 'Customer address book', decision: 'Outside the §D groups; retained for existing callers' },
  { key: 'addressPinMismatchMetres', consumer: 'Address PIN serviceability check', decision: 'Outside the §D groups; retained for existing callers' },
  { key: 'mapCacheTtlSeconds', consumer: 'Map/geocode cache', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'mapMatrixTopK', consumer: 'ETA matrix lookup', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'mapMatrixMaxPairs', consumer: 'ETA matrix lookup', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'mapFallbackSpeedKph', consumer: 'ETA fallback estimate', decision: 'Estimation tuning; operator configuration' },
  { key: 'dispatchScoreWeightsEta', consumer: 'Dispatch offer scoring', decision: 'Algorithm tuning; operator configuration' },
  { key: 'dispatchScoreWeightsIdle', consumer: 'Dispatch offer scoring', decision: 'Algorithm tuning; operator configuration' },
  { key: 'dispatchScoreWeightsAcceptance', consumer: 'Dispatch offer scoring', decision: 'Algorithm tuning; operator configuration' },
  { key: 'locationRetentionDays', consumer: 'Rider location retention', decision: 'Retention safeguard; operator configuration' },
  { key: 'locationMinIntervalSeconds', consumer: 'Rider location ingest', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'locationMinDistanceMetres', consumer: 'Rider location ingest', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'locationMaxBatchPoints', consumer: 'Rider location ingest', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'locationMaxAccuracyMetres', consumer: 'Rider location ingest quality gate', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'locationMaxSpeedMps', consumer: 'Rider location ingest quality gate', decision: 'Infrastructure tuning; operator configuration' },
  { key: 'etaRoadFactor', consumer: 'ETA estimation', decision: 'Estimation tuning; operator configuration' },
  { key: 'etaAvgSpeedKph', consumer: 'ETA estimation', decision: 'Estimation tuning; operator configuration' },
  { key: 'etaPublishDeltaMinutes', consumer: 'ETA publication', decision: 'Estimation tuning; operator configuration' },
  { key: 'pickingWeightToleranceBps', consumer: 'Picking weight checks', decision: 'Warehouse tuning beyond the picking SLA; operator configuration' },
  { key: 'pickingDisconnectMinutes', consumer: 'Picking session disconnect handling', decision: 'Warehouse tuning beyond the picking SLA; operator configuration' },
  { key: 'pickingShortRateAlertBps', consumer: 'Picker short-rate alerts', decision: 'Warehouse tuning beyond the picking SLA; operator configuration' },
  { key: 'responseCacheRetentionHours', consumer: 'Support response cache', decision: 'Retention safeguard; operator configuration' },
  { key: 'retentionBatchSize', consumer: 'Retention cleanup workers', decision: 'Retention safeguard; operator configuration' },
  { key: 'fraudWindowHours', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudFailedPaymentThreshold', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudCancellationThreshold', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudCodRefusalThreshold', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudCouponHoardThreshold', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudImpossibleGpsKph', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudPickerShortRateBps', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
  { key: 'fraudPickerMinLines', consumer: 'Fraud signal detection', decision: 'Security tuning; operator configuration' },
]

/** Every server config key the portal can write, across all editor kinds. */
export function allExposedConfigKeys(): string[] {
  return [
    ...SETTINGS.map((s) => s.key),
    ...PAIRS.flatMap((p) => p.items.map((i) => i.key)),
    ...SPECIAL_EDITOR_KEYS,
  ]
}

// ── Exact money handling (rupees ⇄ integer paise, decimal-string based) ────

const MAX_PAISE = 9223372036854775807n

export function parseMoneyToPaise(value: string): string {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error('Enter a valid amount with up to two decimal places.')
  const [whole, fraction = ''] = value.split('.')
  const paise = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0') || '0')
  if (paise > MAX_PAISE) throw new Error('This amount is too large.')
  return paise.toString()
}

export function formatPaiseToRupees(paise: string): string {
  const n = BigInt(paise)
  return `${n / 100n}.${String(n % 100n).padStart(2, '0')}`
}

export function parseWholeNumber(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Enter a whole number.')
  return Number(value)
}

export function parseDecimalNumber(value: string): number {
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) throw new Error('Enter a valid number.')
  return Number(value)
}

// ── Server-schema ranges (mirrored from config-service / phase definitions) ─

export const INTEGER_RANGES: Record<string, [number, number]> = {
  catalogMaxPerOrder: [1, Number.MAX_SAFE_INTEGER], maxCartLines: [1, Number.MAX_SAFE_INTEGER],
  offerTimeoutSeconds: [1, 3600], riderMaxConcurrentTasks: [1, 20], detentionFreeMinutes: [0, 1440],
  deliveryFailureWaitSeconds: [0, 86400], deliveryFailureMinContactAttempts: [1, 20],
  agent_nudge_max_per_week: [0, 7], agent_daily_turn_limit_per_user: [1, 10000],
  catalogLowStockThreshold: [1, Number.MAX_SAFE_INTEGER], inventoryExpirySoonDays: [1, Number.MAX_SAFE_INTEGER],
  supportFirstResponseSlaHours: [1, 720], supportResolutionSlaHours: [1, 2160], supportReopenDays: [0, 90],
  paymentWindowSeconds: [1, 86400], inventoryReservationTtlSeconds: [1, 86400],
  promoSpendCapBps: [0, 10000], codEligibility: [0, 1000],
  catalogPriceApprovalCount: [1, Number.MAX_SAFE_INTEGER], catalogPriceApprovalPercent: [0, 10000],
  catalogImportMaxBytes: [1, Number.MAX_SAFE_INTEGER], catalogImportMaxRows: [1, Number.MAX_SAFE_INTEGER],
  catalogImportBatchSize: [1, 1000], catalogSuggestCacheSeconds: [1, 3600],
  inventoryAdjustmentApprovalUnits: [1, Number.MAX_SAFE_INTEGER], pickingSlaMinutes: [1, 1440],
  maxActivePickTasksPerPicker: [1, 50], handoverMaxAttempts: [1, 20], handoverLockoutSeconds: [0, 86400],
  storeBacklogPauseThreshold: [1, Number.MAX_SAFE_INTEGER], storeNoRidersPauseMinutes: [1, Number.MAX_SAFE_INTEGER],
  maxPauseLengthDays: [1, Number.MAX_SAFE_INTEGER],
  dispatchRadiusM: [1, 100000], dispatchMaxAttempts: [1, 100], dispatchAutoCancelMinutes: [1, 1440],
  dispatchNoRiderAlertAfterAttempts: [1, 100], offerDeclineCooldownSeconds: [0, 86400],
  riderStaleLocationSeconds: [1, 3600], riderHeartbeatStaleSeconds: [1, 3600],
  riderRedispatchMinutes: [1, 1440], riderInactivityOfflineMinutes: [1, 1440],
  geofenceThresholdMetres: [1, 10000], deliveryCodeMaxAttempts: [1, 20], deliveryCodeLockoutSeconds: [1, 86400],
  etaMinMinutes: [0, Number.MAX_SAFE_INTEGER], etaMaxMinutes: [0, Number.MAX_SAFE_INTEGER],
  supportTicketCreationLimitPerHour: [1, 1000], supportMessageMaxLength: [1, 10000],
  ratingAggregateMinimumCount: [1, 10000], lowRatingThreshold: [1, 5],
  ratingWindowHours: [1, 2160], ratingEditHours: [0, 2160],
  reportExportMaxRows: [1, 1000000], reportExportMaxBytes: [1048576, 536870912],
  reportExportTimeoutSeconds: [10, 900], reportExportRetentionDays: [1, 90],
  reportDownloadTtlSeconds: [30, 300], notificationRetentionDays: [1, 3650],
  agent_max_tool_calls_per_turn: [1, 100], agent_max_steps_per_run: [1, 200],
  agent_daily_token_budget_per_user: [1, 10000000], agent_max_qty_per_line: [1, 1000],
  agent_daily_screen_steps_per_user: [1, 10000],
  agent_history_max_tokens: [256, 100000], agent_thread_retention_days: [1, 365],
  agent_confirm_ttl_seconds: [30, 86400], referralCreditExpiryMonths: [1, 12],
}

export const NUMBER_RANGES: Record<string, [number, number]> = {
  riderMaxContinuousHours: [1, 24],
}

/** Decimal keys the server requires to be strictly positive. */
const POSITIVE_NUMBER_KEYS = new Set(['zoneMinAreaM2', 'zoneMaxAreaM2'])

/** Money keys with a positive server-side minimum (wallet-ledger range). */
const MONEY_MIN_PAISE: Record<string, bigint> = {
  referralRewardPaise: 1n,
}

interface ListConstraint { minItems: number; maxItems: number; minItem: number; maxItem: number }

const LIST_CONSTRAINTS: Record<string, ListConstraint> = {
  catalogAllowedGstBps: { minItems: 1, maxItems: 50, minItem: 0, maxItem: 10000 },
  dispatchRadiusWideningStepsM: { minItems: 1, maxItems: 20, minItem: 1, maxItem: 100000 },
}

// ── Display / parse per kind ─────────────────────────────────────────────────

export function displaySettingValue(value: unknown, kind: ConfigKind): string {
  if (kind === 'money' && typeof value === 'string' && /^\d+$/.test(value)) {
    return formatPaiseToRupees(value)
  }
  if (kind === 'time' && typeof value === 'number') return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
  if (kind === 'stringList' && Array.isArray(value)) return value.join(', ')
  if (kind === 'numberList' && Array.isArray(value)) return value.join(', ')
  if (kind === 'codEligibility' && typeof value === 'object' && value !== null) return String((value as { minCompletedPrepaidOrders?: unknown }).minCompletedPrepaidOrders ?? '')
  return String(value ?? '')
}

/**
 * Parse one raw portal input into the typed server value for `setting`,
 * applying kind conversion plus the mirrored server range/list/money
 * constraints. Throws an Error with a portal-ready message on bad input;
 * callers must not write anything when this throws.
 */
export function parseSettingInput(setting: { key: string; kind: ConfigKind }, raw: string): string | number | string[] | number[] {
  const { key, kind } = setting
  if (kind === 'money') {
    const paise = parseMoneyToPaise(raw)
    const min = MONEY_MIN_PAISE[key]
    if (min !== undefined && BigInt(paise) < min) throw new Error('Enter an amount greater than zero.')
    return paise
  }
  if (kind === 'time') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) throw new Error('Enter a valid time.')
    const [hours, minutes] = raw.split(':').map(Number)
    return hours! * 60 + minutes!
  }
  if (kind === 'text') {
    const text = raw.trim()
    if (!text || text.length > 40) throw new Error('Enter a version between 1 and 40 characters.')
    return text
  }
  if (kind === 'stringList') {
    const items = raw.split(',').map((item) => item.trim()).filter(Boolean)
    if (!items.length || items.length > 32) throw new Error('Enter between 1 and 32 document types.')
    if (items.some((item) => item.length > 80)) throw new Error('Each document type must be at most 80 characters.')
    if (new Set(items).size !== items.length) throw new Error('Each document type can appear only once.')
    return items
  }
  if (kind === 'numberList') {
    const items = raw.split(',').map((item) => item.trim()).filter(Boolean)
    if (!items.length) throw new Error('Enter at least one value.')
    const constraint = LIST_CONSTRAINTS[key]
    if (constraint && items.length > constraint.maxItems) throw new Error(`Enter at most ${constraint.maxItems} values.`)
    return items.map((item) => {
      if (!/^\d+$/.test(item) || !Number.isSafeInteger(Number(item))) throw new Error('Enter whole numbers only.')
      const n = Number(item)
      if (constraint && (n < constraint.minItem || n > constraint.maxItem)) {
        throw new Error(`Each value must be between ${constraint.minItem} and ${constraint.maxItem}.`)
      }
      return n
    })
  }
  if (kind === 'number') {
    const n = parseDecimalNumber(raw)
    if (POSITIVE_NUMBER_KEYS.has(key) && n <= 0) throw new Error('Enter a number greater than zero.')
    const range = NUMBER_RANGES[key]
    if (range && (n < range[0] || n > range[1])) throw new Error(`Enter a number between ${range[0]} and ${range[1]}.`)
    return n
  }
  // integer + codEligibility (its inner count shares the codEligibility range)
  const n = parseWholeNumber(raw)
  const range = INTEGER_RANGES[key]
  if (range && (n < range[0] || n > range[1])) throw new Error(`Enter a whole number between ${range[0]} and ${range[1]}.`)
  return n
}
