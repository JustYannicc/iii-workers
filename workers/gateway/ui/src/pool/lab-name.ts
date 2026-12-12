import type { Provider } from "./pool-types.ts";

// The overview groups by lab, so a subscription provider shows its lab's name (approved overview
// mock). Accounts and connections keep the product name the pool view gives.
const labNames = new Map([
  ["codex", "OpenAI"],
  ["claude", "Anthropic"],
  ["xai", "xAI"],
]);

export interface LabIdentity {
  readonly name: string;
}

/**
 * A lab's overview name and its provider app's icons, once the pool view lists its provider.
 * Until then there is no identity: never a raw ID, never a guess.
 */
export const labIdentity = function labIdentity(
  providers: readonly Provider[] | undefined,
  id: string
): LabIdentity | undefined {
  const provider = providers?.find((entry) => entry.id === id);
  return provider && { name: labNames.get(id) ?? provider.name };
};

/** The lab's overview name, or a neutral mark that holds its place until the pool view lands. */
export const labName = (
  providers: readonly Provider[] | undefined,
  id: string
) => labIdentity(providers, id)?.name ?? "…";
