// A backend's contracts (provider-contracts.ts) with the one handler every backend serves alike.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { CONTRACT_VERSION, providerContracts } from "./provider-contracts.ts";

export {
  backendContracts,
  CONTRACT_VERSION,
  MAY_SERVE,
  OPERATIONS,
  parseProviderId,
  providerContracts,
} from "./provider-contracts.ts";
export type { Operation, ProviderContracts } from "./provider-contracts.ts";

/** `<service>::watching::version`, answering the version this package's contract is. */
export const versionLive = (service: string) =>
  implement(providerContracts(service).version, () =>
    Effect.succeed({ version: CONTRACT_VERSION })
  );
