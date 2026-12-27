// The lines of what will act on others inside a call, once its route is built; each refuses every
// call today. A participant comes by the id the call gives: with the route comes their name, held
// against Google.
import { between } from "google-suite/words";
import {
  approvalLine,
  cutNameSized,
  cutSized,
  exact,
  exactList,
  joined,
  line,
  nothing,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import type { Artifact } from "./planned-contracts.ts";

interface InCall {
  readonly account?: string | undefined;
  readonly conference_id: string;
}

const inCall = ({ conference_id }: InCall) =>
  line`the call ${exact(conference_id)}`;

const device = (name: Said, isOn: boolean | undefined) => {
  if (isOn === undefined) {
    return line`${name} as Meet has it`;
  }
  return line`${name} ${isOn ? line`ON` : line`off`}`;
};

export const joinLine = (input: {
  readonly account?: string | undefined;
  readonly camera?: boolean;
  readonly microphone?: boolean;
  readonly space_id: string;
}) =>
  approvalLine(
    line`Join the meeting ${exact(input.space_id)} as the person, ${device(line`microphone`, input.microphone)}, ${device(line`camera`, input.camera)}: everyone in it sees them, and a recording keeps it`,
    { account: input.account }
  );

export const admitLine = ({
  names,
  ...input
}: InCall & { readonly names?: readonly string[] }) => {
  const who = names?.length === 0 ? line`nobody` : exactList(names ?? []);
  return approvalLine(
    line`Let ${names === undefined ? line`EVERYONE who waits` : who} into ${inCall(input)}`,
    { account: input.account }
  );
};

export const removeLine = (
  input: InCall & { readonly participant_id: string }
) =>
  approvalLine(
    // Only "Block" makes "sure a participant doesn't rejoin the same meeting":
    // https://support.google.com/meet/answer/9303164
    line`Throw the participant ${exact(input.participant_id)} out of ${inCall(input)}: not blocked, so they may come back`,
    { account: input.account }
  );

export const muteLine = (
  input: InCall & { readonly participant_id?: string }
) =>
  approvalLine(
    line`Mute ${input.participant_id === undefined ? line`EVERYONE` : line`the participant ${exact(input.participant_id)}`} in ${inCall(input)}: only they can unmute themselves`,
    { account: input.account }
  );

export const chatLine = (input: InCall & { readonly text: string }) =>
  approvalLine(
    // "visible to everyone in the call and internal guests on the calendar invite, even if they're
    // not in the call", but without continuous meeting chat only "while you are in the call":
    // https://support.google.com/meet/answer/9308979
    line`Write ${cutSized(input.text)} to everyone in ${inCall(input)}, and maybe to invited people of the organisation who are not in it`,
    { account: input.account }
  );

type What = typeof Artifact.Type;

const STARTS: Readonly<Record<What, Said>> = {
  recording: line`RECORD`,
  smart_notes: line`Have Gemini take NOTES of`,
  transcript: line`TRANSCRIBE`,
};

export const startLine = (input: InCall & { readonly what: What }) =>
  approvalLine(
    line`${STARTS[input.what]} everyone in ${inCall(input)}: they are told, and invited people may get the file by themselves`,
    { account: input.account }
  );

const STOPS: Readonly<Record<What, Said>> = {
  recording: line`the recording`,
  smart_notes: line`Gemini's notes`,
  transcript: line`the transcript`,
};

export const stopLine = (input: InCall & { readonly what: What }) =>
  approvalLine(
    // Each is stopped by itself, from the list of all that are active:
    // https://support.google.com/meet/answer/12849897
    line`Stop ${STOPS[input.what]} of ${inCall(input)} for everyone. Only this stops: another recording, transcript or notes going on still keep what is said`,
    { account: input.account }
  );

export const pollLine = (
  input: InCall & {
    readonly options: readonly string[];
    readonly question: string;
  }
) =>
  approvalLine(
    // "automatically available to both meeting participants and live stream participants"; the report
    // "contains names and answers": https://support.google.com/meet/answer/10165071
    line`Ask everyone in ${inCall(input)} ${cutSized(input.question)}, to choose from ${joined(input.options.map((each) => cutNameSized(each)))}; live stream viewers too. The host gets names with answers`,
    { account: input.account }
  );

export const roomsLine = (
  input: InCall & {
    readonly minutes?: number;
    readonly rooms: readonly {
      readonly name: string;
      readonly participant_ids: readonly string[];
    }[];
  }
) => {
  const moves = input.rooms.map(
    ({ name, participant_ids }) =>
      line`${exact(name)} with ${participant_ids.length === 0 ? line`nobody` : between(participant_ids.map(exact), line` and `)}`
  );
  // Each is asked and may stay: "If you click cancel, you'll remain in the main room":
  // https://support.google.com/meet/answer/10099500
  return approvalLine(
    line`Ask the people in ${inCall(input)} to move to breakout rooms${input.minutes === undefined ? nothing : line` for ${input.minutes} min`}: ${joined(moves)}`,
    { account: input.account }
  );
};

export const streamLine = (input: InCall) =>
  approvalLine(
    // "By default, viewers can view and send chat messages":
    // https://support.google.com/meet/answer/9308630
    line`Stream ${inCall(input)} LIVE to everyone the organisation lets watch; they may read its chat and write in it`,
    { account: input.account }
  );
