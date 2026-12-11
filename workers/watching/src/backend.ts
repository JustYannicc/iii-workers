// What a service imports to sit behind the watching layer, and nothing else: the contracts it
// serves, the version they are, the shapes it answers in, the failures it may answer with, and
// the mapping of connect's failures into them. `watching/contracts` is what a caller of the layer
// imports.
export {
  backendContracts,
  CONTRACT_VERSION,
  OPERATIONS,
  providerContracts,
  versionLive,
} from "./provider.ts";
export type { Operation, ProviderContracts } from "./provider.ts";
export { asServiceFailed, providerFailures } from "./failures.ts";
export type { ConnectLike } from "./failures.ts";
export {
  Entry,
  Instant,
  Item,
  ItemId,
  ItemKind,
  KNOWN_CODES,
  List,
  ListKind,
  NotOffered,
  NotPossible,
  Play,
  Progress,
  ServiceFailed,
  Subscription,
  SubscriptionKind,
} from "./shapes.ts";
