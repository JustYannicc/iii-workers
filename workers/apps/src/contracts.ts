// What the worker offers: ids, typed input and output, typed failures. The engine shows the
// JSON Schemas derived from these. The page imports page-contracts.ts, a part of them.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export {
  onAccess,
  ChangedMeanwhile,
  checkAutomations,
  describeRun,
  describeSave,
  describeSwitch,
  getAutomation,
  holdChat,
  listAutomations,
  NoAnswer,
  NoSuchAutomation,
  NotSaved,
  NotAllowedHere,
  NotStarted,
  OnlyItsChat,
  onTrigger,
  openStep,
  runAutomation,
  saveAutomation,
  startChat,
  switchAutomation,
  tell,
  think,
} from "./automations/contracts.ts";
export { AppNotFound, changed, get, list, map } from "./page-contracts.ts";
export { onRouterReady, stream } from "./automations/provider-contracts.ts";

/**
 * The target of the engine's own change events. It reads nothing of what it is handed: it only
 * says something may have changed, and the worker looks for itself (changes.ts).
 */
export const engineChanged = defineFunction({
  description:
    "Told by the engine that its workers, functions or observers changed; apps then looks what changed. Not for agents.",
  id: "apps::on-engine-changed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  readOnly: true,
});
