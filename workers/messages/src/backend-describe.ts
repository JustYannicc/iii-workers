// What approval-gate shows a person for a held write of a backend: one describe function per write
// that sends, named `<id>::describe`, and the line it answers. The hub's own describe lines say
// everything the person approves; a backend's only names what the call names, since it is asked
// only by the hub. Built from the call's arguments alone: nothing is looked up, nothing changes.
import { describeContract } from "person-approval/contract";

import type { ServedContracts } from "./backend.ts";

/** The describe contract of each backend write that sends. */
export const describeContractsOf = (served: ServedContracts) => ({
  describeAdmins: describeContract(served.admins),
  describeBlock: describeContract(served.block),
  describeCall: describeContract(served.call),
  describeCreate: describeContract(served.create),
  describeDelete: describeContract(served.delete),
  describeEdit: describeContract(served.edit),
  describeForward: describeContract(served.forward),
  describeLeave: describeContract(served.leave),
  describeLocation: describeContract(served.location),
  describeMarkRead: describeContract(served.markRead),
  describeMembers: describeContract(served.members),
  describePin: describeContract(served.pin),
  describePoll: describeContract(served.poll),
  describeProfile: describeContract(served.profile),
  describeReact: describeContract(served.react),
  describeReport: describeContract(served.report),
  describeSend: describeContract(served.send),
  describeStart: describeContract(served.start),
  describeStory: describeContract(served.story),
  describeTyping: describeContract(served.typing),
  describeUpdate: describeContract(served.update),
});

/** The ids a held call names, as a person reads them; what else it holds is left out. */
export interface NamedIds {
  readonly account?: string;
  readonly chat?: string;
  readonly from_chat?: string;
  readonly message?: string;
}

/** One line for a held call of `spec`: what it does, and the account, chat and message it names. */
export const backendCallLine = (
  spec: { readonly description: string },
  ids: NamedIds
) => {
  const named = [
    ids.account === undefined ? [] : [`account ${ids.account}`],
    ids.chat === undefined ? [] : [`chat ${ids.chat}`],
    ids.from_chat === undefined ? [] : [`from chat ${ids.from_chat}`],
    ids.message === undefined ? [] : [`message ${ids.message}`],
  ].flat();
  return named.length === 0
    ? spec.description
    : `${spec.description.replace(/\.$/u, "")}: ${named.join(", ")}`;
};
