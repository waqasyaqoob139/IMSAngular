/** Lowercase text with all whitespace removed — "7 up" and "7up" match the same. */
export function compactSearchText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/\s+/g, '');
}

/** Case- and whitespace-insensitive "contains" for list/search filters. */
export function flexibleTextContains(field: string | null | undefined, query: string | null | undefined): boolean {
  const compactQuery = compactSearchText(query);
  if (!compactQuery) return true;
  return compactSearchText(field).includes(compactQuery);
}

/** Case- and whitespace-insensitive equality. */
export function flexibleTextEquals(field: string | null | undefined, query: string | null | undefined): boolean {
  const compactQuery = compactSearchText(query);
  if (!compactQuery) return false;
  return compactSearchText(field) === compactQuery;
}
