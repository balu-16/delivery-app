/**
 * Shared product-name normalisation (Phase 6 extraction).
 *
 * Live catalog shape puts the weight in the product NAME ("Apple 400 g")
 * with variantName "Standard pack", while real products invert it
 * ("A2 milk" / "500 ml"). Normalise both ways, identically for Catalog
 * tiles, the quick-view sheet and the product-details page:
 * quantity = trailing size in name, else variantName (unless generic).
 */
const SIZE_SUFFIX = /\s*(\d+(?:\.\d+)?\s*(?:g|kg|ml|l|litre|litres|liter|liters))\s*$/i;
const GENERIC_VARIANT = /^(standard pack|pack|piece|pc|unit|item)$/i;

export interface SizedItem {
  name: string;
  variantName: string;
}

export function splitSize(name: string): { base: string; size?: string } {
  const match = SIZE_SUFFIX.exec(name.trim());
  if (!match) return { base: name.trim() };
  const base = name.trim().slice(0, match.index).trim();
  return base ? { base, size: match[1]!.replace(/\s+/g, ' ').trim() } : { base: name.trim() };
}

export function quantityLabelOf(item: SizedItem): string {
  const fromName = splitSize(item.name).size;
  if (fromName) return fromName;
  return GENERIC_VARIANT.test(item.variantName.trim()) ? '' : item.variantName.trim();
}

export function baseNameOf(item: SizedItem): string {
  return splitSize(item.name).base || item.name.trim();
}

/** Size in grams/ml when the quantity label is a plain weight/volume. */
export function parseSizeQuantity(label: string): { amount: number; unit: 'g' | 'ml' } | null {
  const match = /^(\d+(?:\.\d+)?)\s*(g|kg|ml|l|litres?|liters?)$/i.exec(label.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  if (unit === 'kg') return { amount: amount * 1000, unit: 'g' };
  if (unit === 'l' || unit.startsWith('lit') || unit.startsWith('liter')) return { amount: amount * 1000, unit: 'ml' };
  return { amount, unit: unit === 'g' ? 'g' : 'ml' };
}

/** e.g. "₹0.75 per 100 g" from a parseable size label; null when not parseable. */
export function perUnitLabelOf(item: SizedItem, sellingPaise: string, format: (paise: string) => string): string | null {
  const parsed = parseSizeQuantity(quantityLabelOf(item));
  if (!parsed || parsed.amount <= 0 || !/^\d+$/.test(sellingPaise)) return null;
  return `${format(String(Math.round((Number(sellingPaise) / parsed.amount) * 100)))} per 100 ${parsed.unit}`;
}
