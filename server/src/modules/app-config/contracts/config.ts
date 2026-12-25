import type { PhaseConfigValues } from './phase-config.js';
export const INVENTORY_CONFIG_DEFAULTS = {
  catalogLowStockThreshold: 5,
  inventoryExpirySoonDays: 7,
} as const;
/** Fee slabs are ascending order-value ceilings; the last slab may use null for "above". */
export interface DeliveryFeeSlab {
  maxOrderValuePaise: string | null;
  feePaise: string;
}
export interface CodEligibility {
  minCompletedPrepaidOrders: number;
}
export interface FeeTaxRule {
  appliesTo: 'DELIVERY' | 'HANDLING' | 'SMALL_CART' | 'SURGE' | 'ALL';
  taxBps: number;
  split: 'CGST_SGST' | 'IGST';
}
export interface ConfigValues extends PhaseConfigValues {
  agent_max_tool_calls_per_turn: number;
  agent_max_steps_per_run: number;
  agent_daily_turn_limit_per_user: number;
  agent_daily_token_budget_per_user: number;
  /** On-screen agent decisions per customer per IST day. */
  agent_daily_screen_steps_per_user: number;
  /** Whether screen-step screenshots may reach the primary model. */
  agent_screen_image_mode: 'off' | 'primary_only';
  agent_confirm_ttl_seconds: number;
  agent_max_order_value_paise: string;
  agent_max_qty_per_line: number;
  agent_history_max_tokens: number;
  agent_thread_retention_days: number;
  agent_proactive_nudges_enabled: boolean;
  agent_nudge_max_per_week: number;
  agent_trusted_mode_enabled: false;
  inventoryReservationTtlSeconds: number;
  inventoryAdjustmentApprovalUnits: number;
  inventoryExpirySoonDays: number;
  catalogLowStockThreshold: number;
  catalogMaxPerOrder: number;
  catalogAllowedGstBps: number[];
  maxCartLines: number;
  cartRetentionDays: number;
  minOrderPaise: string;
  maxOrderPaise: string;
  maxCodPaise: string;
  deliveryFeeSlabs: DeliveryFeeSlab[];
  freeDeliveryThresholdPaise: string;
  handlingFeePaise: string;
  smallCartThresholdPaise: string;
  smallCartFeePaise: string;
  surgeFeePaise: string;
  paymentWindowSeconds: number;
  couponValidationAttemptsPerWindow: number;
  refundDestinationPolicy: 'original' | 'original_then_wallet' | 'wallet';
  promoSpendCapBps: number;
  walletLowBalanceThresholdPaise: string;
  topupMinPaise: string;
  topupMaxPaise: string;
  topupMonthlyCapPaise: string;
  codEligibility: CodEligibility;
  feeTaxRules: FeeTaxRule[];
  catalogPriceApprovalCount: number;
  catalogPriceApprovalPercent: number;
  catalogImportMaxBytes: number;
  catalogImportMaxRows: number;
  catalogImportBatchSize: number;
  catalogSuggestCacheSeconds: number;
  addressMaxPerUser: number;
  addressPinMismatchMetres: number;
  zoneMinAreaM2: number;
  zoneMaxAreaM2: number;
  mapCacheTtlSeconds: number;
  mapMatrixTopK: number;
  mapMatrixMaxPairs: number;
  mapFallbackSpeedKph: number;
  storeBacklogPauseThreshold: number;
  storeNoRidersPauseMinutes: number;
  pickingSlaMinutes: number;
  maxActivePickTasksPerPicker: number;
  handoverMaxAttempts: number;
  handoverLockoutSeconds: number;
  etaMinMinutes: number;
  etaMaxMinutes: number;
  requiredRiderDocuments: string[];
  termsVersion: string;
  privacyVersion: string;
  maxPauseLengthDays: number;
  dispatchTrigger: 'ON_PICK_START' | 'ON_PACKED';
  dispatchRadiusM: number;
  dispatchRadiusWideningStepsM: number[];
  dispatchMaxAttempts: number;
  dispatchAutoCancelMinutes: number;
  dispatchNoRiderAlertAfterAttempts: number;
  offerTimeoutSeconds: number;
  offerDeclineCooldownSeconds: number;
  riderMaxConcurrentTasks: number;
  riderStaleLocationSeconds: number;
  riderHeartbeatStaleSeconds: number;
  riderRedispatchMinutes: number;
  riderInactivityOfflineMinutes: number;
  riderMaxContinuousHours: number;
  cashInHandLimitPaise: string;
  earningsBasePaise: string;
  earningsPerKmPaise: string;
  detentionFreeMinutes: number;
  detentionPerMinutePaise: string;
  deliveryCodeMaxAttempts: number;
  deliveryCodeLockoutSeconds: number;
  deliveryFailureWaitSeconds: number;
  deliveryFailureMinContactAttempts: number;
  geofenceThresholdMetres: number;
  dispatchScoreWeightsEta: number;
  dispatchScoreWeightsIdle: number;
  dispatchScoreWeightsAcceptance: number;
  locationRetentionDays: number;
  locationMinIntervalSeconds: number;
  locationMinDistanceMetres: number;
  locationMaxBatchPoints: number;
  locationMaxAccuracyMetres: number;
  locationMaxSpeedMps: number;
  etaRoadFactor: number;
  etaAvgSpeedKph: number;
  etaPublishDeltaMinutes: number;
  notificationQuietHoursStart: number;
  notificationQuietHoursEnd: number;
  pickingWeightToleranceBps: number;
  pickingDisconnectMinutes: number;
  pickingShortRateAlertBps: number;
  referralIssuanceEnabled: boolean;
  referralRewardPaise: string;
  referralCreditExpiryMonths: number;
}
export type ConfigKey = keyof ConfigValues;
export interface AppConfig {
  getMany?<K extends ConfigKey>(
    keys: readonly K[],
    tx?: import('../../../platform/database/database.js').TransactionContext,
  ): Promise<Pick<ConfigValues, K>>;
  get<K extends ConfigKey>(
    key: K,
    tx?: import('../../../platform/database/database.js').TransactionContext,
  ): Promise<ConfigValues[K]>;
}
export const APP_CONFIG = Symbol('APP_CONFIG');

export const FEATURE_FLAG_KEYS = [
  'agent_enabled',
  'customer_location_required',
  'online_payments_enabled',
  'wallet_enabled',
  'cod_enabled',
  'subscriptions_enabled',
  'auto_substitution',
  'reinstate_expired_orders',
  'surge_enabled',
] as const;
export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];
export interface ConfigChange {
  key: ConfigKey;
  value: unknown;
  /** Current revision as a decimal string; "0" means the default with no row. */
  expectedVersion?: string;
}
export interface ConfigChangeResult {
  key: string;
  value: unknown;
  version: string;
}
export interface AdminConfig extends AppConfig {
  snapshot(): Promise<{
    config: ConfigValues;
    flags: Record<FeatureFlagKey, boolean>;
    configRevisions: Record<string, string>;
    flagRevisions: Record<string, string>;
  }>;
  flag(
    key: FeatureFlagKey,
    tx?: import('../../../platform/database/database.js').TransactionContext,
  ): Promise<boolean>;
  update(actorId: string, key: ConfigKey, value: unknown, expectedVersion?: string): Promise<void>;
  updateBatch(actorId: string, changes: readonly ConfigChange[]): Promise<ConfigChangeResult[]>;
  setFlag(
    actorId: string,
    key: FeatureFlagKey,
    enabled: boolean,
    expectedVersion?: string,
  ): Promise<void>;
}
export const ADMIN_CONFIG = Symbol('ADMIN_CONFIG');
