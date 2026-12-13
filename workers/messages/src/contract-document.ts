// The backend contract as one JSON document, for a backend that is not written in TypeScript
// (a phone app serving SMS): every function's id, description and JSON Schemas as the engine
// registers them, the failures it may answer with, and how the hub is handed events.
// `pnpm --filter messages contract` writes it to backend-contract.json; a test keeps the two equal.
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { jsonFormat } from "../../../packages/iii-effect/src/contract.ts";
import { backendContracts } from "./backend.ts";
import { deliver } from "./contracts.ts";
import { BackendFailure, NotRaised, Refused } from "./model.ts";

const PLACEHOLDER = "{backend}";

export const contractDocument = () => {
  const functions = Object.values(backendContracts(PLACEHOLDER))
    .map((spec) => ({
      description: spec.description,
      id: spec.id,
      metadata: { internal: true },
      read_only: spec.readOnly === true,
      request_format: jsonFormat(spec.input),
      response_format: jsonFormat(spec.output),
    }))
    .toSorted((a, b) => a.id.localeCompare(b.id));
  return {
    about: [
      `A backend of messages is a worker named messages-${PLACEHOLDER}, ${PLACEHOLDER} being lowercase letters, digits and dashes, that registers every function below with ${PLACEHOLDER} replaced, with metadata {"internal": true}. The hub finds it by messages-${PLACEHOLDER}::accounts::list and calls nothing else of it.`,
      "Inputs and outputs carry the network's own ids. The hub puts the backend in front of account, chat and attachment ids and takes it off again; message and person ids stay as the backend gave them, always alongside their chat or account.",
      `An operation the network cannot do still answers, with the NotSupported failure. A failure is returned as the error message, a JSON envelope: {"iii-effect": 1, "origin": "<the function's id>", "failure": <one of failure_format>}. Any other error message reaches the caller as a plain failure.`,
      `New, edited and deleted messages are handed to the hub one at a time, in the order they happened, by calling ${deliver.id} through the engine with {"event": {...}}: ids only, never the text, and an event_id made from the change alone (for a new message its chat and id, for an edit something that only grows, such as the edit's time). The hub takes the backend from the engine's name for the calling worker, messages-${PLACEHOLDER}, and refuses any other caller.`,
      `An answer means the engine took messages::on-message. A failure with landed "no" never reached anyone: hand it over again at the next look without counting the attempt. Any other failure may have landed: count it, and after a number of attempts the backend's README names, give the event up and report it as gave_up. Keep what was handed over, and each event's attempts, in iii's state, so a restart neither loses nor repeats it; events are delivered at least once, never exactly once.`,
      "Other people's messages are private: a backend keeps message text and names out of its logs and traces.",
      "A backend answers only the messages hub: it refuses a call whose calling worker, as the engine names it, is not the hub, since every rule a write passes is the hub's.",
      "A write others see (every function that is not read_only, but chats::arrange and chats::mark-unread) is a send in the person's name: before anything else it spends the person's approval of exactly that call through approval::receipt::consume, as person-approval's requirePersonApproval does, and answers NeedsPersonApproval when there is none; its <id>::describe answers approval-gate one line naming what it does and the account, chat and message the call names. Only the agent harness's own calls carry a person's approval, and the hub is not the harness, so today every such write refuses every call.",
    ],
    deliver: {
      description: deliver.description,
      failure_format: jsonFormat(Schema.Union([NotRaised, Refused])),
      id: deliver.id,
      request_format: jsonFormat(deliver.input),
      response_format: jsonFormat(deliver.output),
    },
    failure_format: jsonFormat(
      Schema.Union([BackendFailure, NeedsPersonApproval])
    ),
    functions,
  };
};

export const contractText = () =>
  `${JSON.stringify(contractDocument(), null, 2)}\n`;
