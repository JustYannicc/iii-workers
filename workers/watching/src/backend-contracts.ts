// `watching/backend-contracts`: what a backend's own src/contracts.ts needs, and nothing of Node,
// so the backend's console page can import those contracts. The rest is in `watching/backend`.
export { backendContracts, CONTRACT_VERSION } from "./provider-contracts.ts";
export {
  Item,
  ItemId,
  List,
  NotOffered,
  NotPossible,
  ServiceFailed,
  Subscription,
} from "./shapes.ts";
