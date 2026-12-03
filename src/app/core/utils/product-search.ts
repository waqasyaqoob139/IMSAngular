import { compactSearchText, flexibleTextContains, flexibleTextEquals } from './search-text';

export type ProductSearchMode = 'Name' | 'Serial' | 'Both';

export interface ProductSearchable {
  productName: string;
  sku: string;
  serialNo?: string | null;
}

export function parseProductSearchMode(value: string | null | undefined): ProductSearchMode {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'serial') return 'Serial';
  if (v === 'name') return 'Name';
  return 'Both';
}

export function productSearchPlaceholder(
  mode: ProductSearchMode,
  serialWord = 'serial #'
): string {
  switch (mode) {
    case 'Serial':
      return `${serialWord} — Enter to add`;
    case 'Name':
      return 'Search product name — Enter to add';
    default:
      return `Search name or ${serialWord} — Enter to add`;
  }
}

export function productBrowsePlaceholder(
  mode: ProductSearchMode,
  serialWord = 'serial'
): string {
  switch (mode) {
    case 'Serial':
      return `Search by ${serialWord}...`;
    case 'Name':
      return 'Search by name or SKU...';
    default:
      return `Search by name, SKU, or ${serialWord}...`;
  }
}

function serialOf(p: ProductSearchable): string {
  return (p.serialNo ?? '').trim().toLowerCase();
}

/** Strip leading zeros on all-digit serials so "01" and "1" compare equal. */
export function normalizeSerialKey(value: string | null | undefined): string {
  const s = (value ?? '').trim().toLowerCase();
  if (!s) return '';
  if (/^\d+$/.test(s)) {
    const stripped = s.replace(/^0+/, '');
    return stripped.length ? stripped : '0';
  }
  return s;
}

export function serialsMatch(productSerial: string | null | undefined, query: string): boolean {
  const a = normalizeSerialKey(productSerial);
  const b = normalizeSerialKey(query);
  return !!a && !!b && a === b;
}

export function findExactSerialProduct<T extends ProductSearchable>(
  products: T[],
  query: string
): T | undefined {
  const q = query.trim();
  if (!q) return undefined;
  return products.find(p => serialsMatch(p.serialNo, q));
}

function matchesNameOrSku(p: ProductSearchable, q: string): boolean {
  return flexibleTextContains(p.productName, q) || flexibleTextContains(p.sku, q);
}

function matchesSerial(p: ProductSearchable, q: string): boolean {
  const s = serialOf(p);
  if (!s) return false;
  return s === q || s.startsWith(q) || s.includes(q) || serialsMatch(p.serialNo, q);
}

/** Filter products for the dropdown list based on setup mode. */
export function filterProductsBySearchMode<T extends ProductSearchable>(
  products: T[],
  query: string,
  mode: ProductSearchMode
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return products;

  switch (mode) {
    case 'Serial':
      return products.filter(p => matchesSerial(p, q));
    case 'Name':
      return products.filter(p => matchesNameOrSku(p, q));
    default:
      return products.filter(p => matchesSerial(p, q) || matchesNameOrSku(p, q));
  }
}

/**
 * Immediate Enter match from an already-loaded list: exact serial (including 01 vs 1)
 * or exact name/SKU. Partial contains matches must go through the API so a leftover
 * browse page cannot steal the serial lookup.
 */
/**
 * Same size, different spelling: "1 ltr", "1lit", "1 litre" compare equal.
 * "500 ml" stays different from "1 ltr", and "10 ltr" stays different from "1 ltr".
 */
function canonicalProductText(value: string | null | undefined): string {
  const spaced = (value ?? '')
    .toLowerCase()
    .replace(/(\d)\s*(millilitres?|milliliters?|mls?)\b/g, '$1ml')
    .replace(/(\d)\s*(litres?|liters?|ltrs?|lits?)\b/g, '$1l')
    .replace(/(\d)\s*(kilograms?|kgs?)\b/g, '$1kg')
    .replace(/(\d)\s*(grams?|gms?)\b/g, '$1g');
  return compactSearchText(spaced);
}

export function findImmediateEnterMatch<T extends ProductSearchable>(
  products: T[],
  query: string,
  mode: ProductSearchMode
): T | undefined {
  const q = query.trim();
  if (!q) return undefined;
  if (mode !== 'Name') {
    const serial = findExactSerialProduct(products, q);
    if (serial) return serial;
  }
  if (mode !== 'Serial') {
    const canonQ = canonicalProductText(q);
    const skuQ = compactSearchText(q);
    const hits = products.filter(
      p => canonicalProductText(p.productName) === canonQ || compactSearchText(p.sku) === skuQ
    );
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      const nameKey = compactSearchText(hits[0].productName);
      if (hits.every(p => compactSearchText(p.productName) === nameKey)) return hits[0];
    }
  }
  return undefined;
}

/** Whole numbers in the typed text. "500" must not match "1" or "1500". */
function queryNumberTokens(value: string): string[] {
  return value.match(/\d+/g) ?? [];
}

function coversQueryNumbers(candidate: string, query: string): boolean {
  const needed = queryNumberTokens(query);
  if (!needed.length) return true;
  const have = new Set(queryNumberTokens(candidate));
  return needed.every(n => have.has(n));
}

/**
 * Safe Enter match for similar names (Ch Water 1lit vs Ch Water 500 ml).
 * Exact serial, name, or SKU wins. Otherwise add a row only when it is the only
 * product name that fits, and every number typed is in that name.
 * A shorter or earlier row is never chosen just because it shares a prefix.
 */
export function findBestProductMatch<T extends ProductSearchable>(
  products: T[],
  query: string,
  mode: ProductSearchMode
): T | undefined {
  const exact = findImmediateEnterMatch(products, query, mode);
  if (exact) return exact;

  const q = query.trim();
  const n = q.toLowerCase();
  const canonQ = canonicalProductText(q);
  if (!canonQ || !products.length) return undefined;

  const hits: T[] = [];

  for (const p of products) {
    let matched = false;

    if (mode !== 'Name') {
      const s = serialOf(p);
      if (s && (s === n || s.startsWith(n) || serialsMatch(p.serialNo, q)) && coversQueryNumbers(s, q)) {
        matched = true;
      }
    }

    if (mode !== 'Serial') {
      const name = canonicalProductText(p.productName);
      const sku = compactSearchText(p.sku);
      const text = `${p.productName} ${p.sku}`;
      const nameHit =
        name.startsWith(canonQ) ||
        sku.startsWith(canonQ) ||
        name.includes(canonQ) ||
        sku.includes(canonQ);
      if (nameHit && coversQueryNumbers(text, q)) matched = true;
    }

    if (matched) hits.push(p);
  }

  if (hits.length === 1) return hits[0];
  if (!hits.length) return undefined;

  const nameKey = compactSearchText(hits[0].productName);
  if (hits.every(p => compactSearchText(p.productName) === nameKey)) return hits[0];
  return undefined;
}

/** Resolve best product match on Enter based on setup mode. */
export function resolveProductBySearchMode<T extends ProductSearchable>(
  products: T[],
  query: string,
  mode: ProductSearchMode
): T | undefined {
  const n = query.trim().toLowerCase();
  const compactQ = compactSearchText(query);
  if (!n) return undefined;

  const bySerialExact = () => findExactSerialProduct(products, query);
  const bySerialStarts = () => products.find(p => serialOf(p).startsWith(n) || serialsMatch(p.serialNo, query));
  const byNameExact = () =>
    products.find(p => flexibleTextEquals(p.productName, query) || flexibleTextEquals(p.sku, query));
  const byNameStarts = () =>
    products.find(
      p =>
        compactSearchText(p.productName).startsWith(compactQ) ||
        compactSearchText(p.sku).startsWith(compactQ)
    );
  const byNameContains = () =>
    products.find(p => flexibleTextContains(p.productName, query) || flexibleTextContains(p.sku, query));

  if (mode === 'Serial') {
    return bySerialExact() ?? bySerialStarts() ?? products.find(p => matchesSerial(p, n));
  }

  if (mode === 'Name') {
    return byNameExact() ?? byNameStarts() ?? byNameContains();
  }

  // Both — prefer exact serial, then exact name, then starts-with
  return (
    bySerialExact() ??
    byNameExact() ??
    bySerialStarts() ??
    byNameStarts() ??
    products.find(p => matchesSerial(p, n) || matchesNameOrSku(p, n))
  );
}
