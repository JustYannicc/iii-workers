// The hub with the writes no backend carries yet served as they will be once one does: the kept
// code of each (writes-ahead.ts) behind the person's approval, on its contract as built
// (`asBuilt`, without `refuses`), and its line without the refusal in front. The hub itself serves
// their refusals (src/not-carried.ts), so carrying one is moving its line into src/writes.ts.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";
import { asBuilt } from "person-approval/testing";

import * as c from "../../src/contracts.ts";
import * as described from "../../src/describe.ts";
import { functions } from "../../src/functions.ts";
import { notCarried } from "../../src/not-carried.ts";
import * as ahead from "../../src/writes-ahead.ts";

const writes = [
  implement(asBuilt(c.chatsMembers), (input) =>
    requirePersonApproval(asBuilt(c.chatsMembers)).pipe(
      Effect.andThen(ahead.membersOnceCarried(input))
    )
  ),
  implement(asBuilt(c.chatsAdmins), (input) =>
    requirePersonApproval(asBuilt(c.chatsAdmins)).pipe(
      Effect.andThen(ahead.adminsOnceCarried(input))
    )
  ),
  implement(asBuilt(c.pollsCreate), (input) =>
    requirePersonApproval(asBuilt(c.pollsCreate)).pipe(
      Effect.andThen(ahead.pollOnceCarried(input))
    )
  ),
  implement(asBuilt(c.callsStart), (input) =>
    requirePersonApproval(asBuilt(c.callsStart)).pipe(
      Effect.andThen(ahead.callOnceCarried(input))
    )
  ),
  implement(asBuilt(c.locationsShare), (input) =>
    requirePersonApproval(asBuilt(c.locationsShare)).pipe(
      Effect.andThen(ahead.locationOnceCarried(input))
    )
  ),
  implement(asBuilt(c.report), (input) =>
    requirePersonApproval(asBuilt(c.report)).pipe(
      Effect.andThen(ahead.reportOnceCarried(input))
    )
  ),
  implement(asBuilt(c.forward), (input) =>
    requirePersonApproval(asBuilt(c.forward)).pipe(
      Effect.andThen(ahead.forwardOnceCarried(input))
    )
  ),
  implement(asBuilt(c.chatsStart), (input) =>
    requirePersonApproval(asBuilt(c.chatsStart)).pipe(
      Effect.andThen(ahead.startOnceCarried(input))
    )
  ),
  implement(asBuilt(c.chatsCreate), (input) =>
    requirePersonApproval(asBuilt(c.chatsCreate)).pipe(
      Effect.andThen(ahead.createOnceCarried(input))
    )
  ),
  implement(asBuilt(c.storiesPost), (input) =>
    requirePersonApproval(asBuilt(c.storiesPost)).pipe(
      Effect.andThen(ahead.storyOnceCarried(input))
    )
  ),
  implement(asBuilt(c.chatsLeave), (input) =>
    requirePersonApproval(asBuilt(c.chatsLeave)).pipe(
      Effect.andThen(ahead.leaveOnceCarried(input))
    )
  ),
  implement(asBuilt(c.pin), (input) =>
    requirePersonApproval(asBuilt(c.pin)).pipe(
      Effect.andThen(ahead.pinOnceCarried(input))
    )
  ),
  implement(asBuilt(c.peopleBlock), (input) =>
    requirePersonApproval(asBuilt(c.peopleBlock)).pipe(
      Effect.andThen(ahead.blockOnceCarried(input))
    )
  ),
  implement(asBuilt(c.profileUpdate), (input) =>
    requirePersonApproval(asBuilt(c.profileUpdate)).pipe(
      Effect.andThen(ahead.profileOnceCarried(input))
    )
  ),
  implement(asBuilt(c.chatsUpdate), (input) =>
    requirePersonApproval(asBuilt(c.chatsUpdate)).pipe(
      Effect.andThen(ahead.updateOnceCarried(input))
    )
  ),
  implement(asBuilt(c.typing), (input) =>
    requirePersonApproval(asBuilt(c.typing)).pipe(
      Effect.andThen(ahead.typingOnceCarried(input))
    )
  ),
] as const;
const lines = [
  implementDescription(
    describeContract(asBuilt(c.chatsMembers)),
    described.membersLine
  ),
  implementDescription(
    describeContract(asBuilt(c.chatsAdmins)),
    described.adminsLine
  ),
  implementDescription(
    describeContract(asBuilt(c.pollsCreate)),
    described.pollLine
  ),
  implementDescription(
    describeContract(asBuilt(c.callsStart)),
    described.callLine
  ),
  implementDescription(
    describeContract(asBuilt(c.locationsShare)),
    described.locationLine
  ),
  implementDescription(
    describeContract(asBuilt(c.report)),
    described.reportLine
  ),
  implementDescription(
    describeContract(asBuilt(c.forward)),
    described.forwardLine
  ),
  implementDescription(
    describeContract(asBuilt(c.chatsStart)),
    described.startLine
  ),
  implementDescription(
    describeContract(asBuilt(c.chatsCreate)),
    described.createLine
  ),
  implementDescription(
    describeContract(asBuilt(c.storiesPost)),
    described.storyLine
  ),
  implementDescription(
    describeContract(asBuilt(c.chatsLeave)),
    described.leaveLine
  ),
  implementDescription(describeContract(asBuilt(c.pin)), described.pinLine),
  implementDescription(
    describeContract(asBuilt(c.peopleBlock)),
    described.blockLine
  ),
  implementDescription(
    describeContract(asBuilt(c.profileUpdate)),
    described.profileLine
  ),
  implementDescription(
    describeContract(asBuilt(c.chatsUpdate)),
    described.updateLine
  ),
  implementDescription(
    describeContract(asBuilt(c.typing)),
    described.typingLine
  ),
] as const;

const refused: ReadonlySet<string> = new Set(
  notCarried.flatMap(({ spec }) => [spec.id, `${spec.id}::describe`])
);
export const asBuiltFunctions = [
  ...functions.filter(({ spec }) => !refused.has(spec.id)),
  ...writes,
  ...lines,
] as const;
