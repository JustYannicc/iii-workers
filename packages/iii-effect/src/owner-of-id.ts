/**
 * The worker serving `id`: a model provider's `provider::<id>::…` is served by `provider-<id>`, any
 * other id by its first segment's worker.
 */
export const ownerOfId = (id: string): string => {
  const [first = id, second = ""] = id.split("::");
  return first === "provider" && second !== "" ? `provider-${second}` : first;
};
