// The guard is a pure published rule: it lives in contracts so other modules
// (orders) can use it without importing serviceability internals.
export {
  ensureAddressChangeAllowed,
  type AddressChangeContext,
} from '../contracts/address-change.js';
