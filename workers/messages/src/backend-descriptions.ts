// The describe functions a backend serves, one per write that sends: `serve(...backendDescriptions(
// "<backend>"))`. Each answers the line `backendCallLine` makes from the call's arguments.
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription } from "person-approval";
import type { describeContract } from "person-approval/contract";

import { backendCallLine } from "./backend-describe.ts";
import type { NamedIds } from "./backend-describe.ts";
import { backendContracts } from "./backend.ts";

const described = <I extends NamedIds, O, E>(
  spec: FunctionSpec<I, O, E>,
  contract: ReturnType<typeof describeContract<I, O, E>>
) => implementDescription(contract, (input: I) => backendCallLine(spec, input));

/** The describe function of every write of `backend` that sends. */
export const backendDescriptions = (backend: string) => {
  const b = backendContracts(backend);
  return [
    described(b.admins, b.describeAdmins),
    described(b.block, b.describeBlock),
    described(b.call, b.describeCall),
    described(b.create, b.describeCreate),
    described(b.delete, b.describeDelete),
    described(b.edit, b.describeEdit),
    described(b.forward, b.describeForward),
    described(b.leave, b.describeLeave),
    described(b.location, b.describeLocation),
    described(b.markRead, b.describeMarkRead),
    described(b.members, b.describeMembers),
    described(b.pin, b.describePin),
    described(b.poll, b.describePoll),
    described(b.profile, b.describeProfile),
    described(b.react, b.describeReact),
    described(b.report, b.describeReport),
    described(b.send, b.describeSend),
    described(b.start, b.describeStart),
    described(b.story, b.describeStory),
    described(b.typing, b.describeTyping),
    described(b.update, b.describeUpdate),
  ] as const;
};
