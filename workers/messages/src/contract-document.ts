// The backend contract as one JSON document, for a backend that is not written in TypeScript
// (a phone app serving SMS): every function's id, description and JSON Schemas as the engine
// registers them, the failures it may answer with, and how the hub is handed events.
// `pnpm --filter messages contract` writes it to backend-contract.json; a test keeps the two equal.
import { Schema } from "effect";

import { jsonFormat } from "../../../packages/iii-effect/src/json-format.ts";
import { backendContracts } from "./backend.ts";
import { deliver } from "./contracts.ts";
import { BackendWriteFailure, NotRaised, Refused } from "./model.ts";

const PLACEHOLDER = "{backend}";

export const contractDocument = () => {
  const functions = Object.values(backendContracts(PLACEHOLDER))
    .map((spec) => ({
      // The hub function that asks the person for a write others see; null for the rest.
      approved_by: "approvedBy" in spec ? spec.approvedBy : null,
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
      `An operation the network cannot do still answers, with the NotSupported failure. A failure is returned as the error message, a JSON envelope: {"iii-effect": 1, "origin": "<the function's id>", "failure": <one of failure_format>}. Any other error message reaches the caller of a read as a plain failure, and the caller of a write as OutcomeUnknown.`,
      "OutcomeUnknown is for writes alone (read_only false): the network may have taken the write and no answer says so (none in time, a lost connection, an answer that cannot be read). Never answer Refused or BackendUnavailable then: the write would be made again, and a message would go out twice.",
      `New, edited and deleted messages are handed to the hub one at a time, in the order they happened, by calling ${deliver.id} through the engine with {"event": {...}}: ids only, never the text, and an event_id made from the change alone (for a new message its chat and id, for an edit something that only grows, such as the edit's time). The hub takes the backend from the engine's name for the calling worker, messages-${PLACEHOLDER}, and refuses any other caller.`,
      `An answer means the engine took messages::on-message. A failure with landed "no", or a failed call whose message is JSON with "error": { "code": "caller_unanswered" } (the engine did not say who called), never reached anyone: hand it over again at the next look without counting the attempt. Any other failure may have landed: count it, and after a number of attempts the backend's README names, give the event up and report it as gave_up. Keep what was handed over, and each event's attempts, in iii's state, so a restart neither loses nor repeats it; events are delivered at least once, never exactly once.`,
      "Every chat write carries the native account id checked by the hub. Check the chat still belongs to that account at each write, including after a file upload. Refuse if it changed or cannot be confirmed.",
      "Other people's messages are private: a backend keeps message text and names out of its logs and traces.",
      "A backend answers only the messages hub: it refuses a call whose calling worker, as the engine names it, is not the hub, since every rule a write passes is the hub's.",
      "A write others see (every function that is not read_only, but chats::arrange and chats::mark-unread) is a send in the person's name, approved at its hub function, the same operation under messages::: the hub asks the person for exactly that call and spends the approval before it calls the backend, so the backend asks nobody again; approved_by names that hub function, and is null on every other function. The hub's messages::notes::send calls the backend's send too, without an approval, to the person's own chat, which the hub checks holds nobody but the account at that send. What keeps it safe is that nobody but the hub reaches it: it refuses every other caller before anything else, as above, and is not offered to agents.",
    ],
    deliver: {
      description: deliver.description,
      failure_format: jsonFormat(Schema.Union([NotRaised, Refused])),
      id: deliver.id,
      request_format: jsonFormat(deliver.input),
      response_format: jsonFormat(deliver.output),
    },
    failure_format: jsonFormat(BackendWriteFailure),
    functions,
  };
};

export const contractText = () =>
  `${JSON.stringify(contractDocument(), null, 2)}\n`;
