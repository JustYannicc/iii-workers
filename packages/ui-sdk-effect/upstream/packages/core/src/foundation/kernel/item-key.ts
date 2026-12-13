// A string for any value: ids, form values and lookups use it. Strings pass
// through, objects use their `value` or `id`, unless `itemToValue` says otherwise.
function itemKey(value: unknown, itemToValue?: (value: unknown) => string) {
  if (value === null || value === undefined) {
    return ""
  }
  if (itemToValue) {
    return itemToValue(value)
  }
  if (typeof value === "string") {
    return value
  }
  if (typeof value === "object") {
    const own =
      (value as { value?: unknown; id?: unknown }).value ??
      (value as { id?: unknown }).id
    if (own !== undefined && own !== null && typeof own !== "object") {
      return String(own)
    }
  }
  return String(value)
}

export { itemKey }
