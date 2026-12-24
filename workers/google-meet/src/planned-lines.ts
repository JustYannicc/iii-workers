// The lines of what will act on others inside a call, once its route is built; each refuses every
// call today. A participant comes by the id the call gives: with the route comes their name, held
// against Google.
import type { Artifact } from "./planned-contracts.ts";
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface InCall {
  readonly account?: string | undefined;
  readonly conference_id: string;
}

const inCall = ({ conference_id }: InCall) =>
  `the call ${whole(conference_id)}`;

const device = (name: string, isOn: boolean | undefined) => {
  if (isOn === undefined) {
    return `${name} as Meet has it`;
  }
  return `${name} ${isOn ? "ON" : "off"}`;
};

export const joinLine = (input: {
  readonly account?: string | undefined;
  readonly camera?: boolean;
  readonly microphone?: boolean;
  readonly space_id: string;
}): Line => ({
  account: input.account,
  says: () =>
    `Join the meeting ${whole(input.space_id)} as the person, ${device("microphone", input.microphone)}, ${device("camera", input.camera)}: everyone in it sees them, and a recording keeps it`,
});

export const admitLine = (
  input: InCall & { readonly names?: readonly string[] }
): Line => ({
  account: input.account,
  people: input.names?.map(whole) ?? ["EVERYONE who waits"],
  says: ({ people }) =>
    `Let ${people === "" ? "nobody" : people} into ${inCall(input)}`,
});

export const removeLine = (
  input: InCall & { readonly participant_id: string }
): Line => ({
  account: input.account,
  // Only "Block" makes "sure a participant doesn't rejoin the same meeting":
  // https://support.google.com/meet/answer/9303164
  says: () =>
    `Throw the participant ${whole(input.participant_id)} out of ${inCall(input)}: not blocked, so they may come back`,
});

export const muteLine = (
  input: InCall & { readonly participant_id?: string }
): Line => ({
  account: input.account,
  says: () =>
    `Mute ${input.participant_id === undefined ? "EVERYONE" : `the participant ${whole(input.participant_id)}`} in ${inCall(input)}: only they can unmute themselves`,
});

export const chatLine = (input: InCall & { readonly text: string }): Line => ({
  account: input.account,
  // "visible to everyone in the call and internal guests on the calendar invite, even if they're
  // not in the call", but without continuous meeting chat only "while you are in the call":
  // https://support.google.com/meet/answer/9308979
  says: ({ most }) =>
    `Write ${quoted(input.text, most)} to everyone in ${inCall(input)}, and maybe to invited people of the organisation who are not in it`,
});

type What = typeof Artifact.Type;

const STARTS: Readonly<Record<What, string>> = {
  recording: "RECORD",
  smart_notes: "Have Gemini take NOTES of",
  transcript: "TRANSCRIBE",
};

export const startLine = (input: InCall & { readonly what: What }): Line => ({
  account: input.account,
  says: () =>
    `${STARTS[input.what]} everyone in ${inCall(input)}: they are told, and invited people may get the file by themselves`,
});

const STOPS: Readonly<Record<What, string>> = {
  recording: "the recording",
  smart_notes: "Gemini's notes",
  transcript: "the transcript",
};

export const stopLine = (input: InCall & { readonly what: What }): Line => ({
  account: input.account,
  // Each is stopped by itself, from the list of all that are active:
  // https://support.google.com/meet/answer/12849897
  says: () =>
    `Stop ${STOPS[input.what]} of ${inCall(input)} for everyone. Only this stops: another recording, transcript or notes going on still keep what is said`,
});

export const pollLine = (
  input: InCall & {
    readonly options: readonly string[];
    readonly question: string;
  }
): Line => ({
  account: input.account,
  // "automatically available to both meeting participants and live stream participants"; the report
  // "contains names and answers": https://support.google.com/meet/answer/10165071
  says: ({ most }) =>
    `Ask everyone in ${inCall(input)} ${quoted(input.question, most)}, to choose from ${input.options.map((each) => quoted(each, most)).join(", ")}; live stream viewers too. The host gets names with answers`,
});

export const roomsLine = (
  input: InCall & {
    readonly minutes?: number;
    readonly rooms: readonly {
      readonly name: string;
      readonly participant_ids: readonly string[];
    }[];
  }
): Line => ({
  account: input.account,
  people: input.rooms.map(
    ({ name, participant_ids }) =>
      `${whole(name)} with ${participant_ids.length === 0 ? "nobody" : participant_ids.map(whole).join(" and ")}`
  ),
  // Each is asked and may stay: "If you click cancel, you'll remain in the main room":
  // https://support.google.com/meet/answer/10099500
  says: ({ people }) =>
    `Ask the people in ${inCall(input)} to move to breakout rooms${input.minutes === undefined ? "" : ` for ${input.minutes} min`}: ${people}`,
});

export const streamLine = (input: InCall): Line => ({
  account: input.account,
  // "By default, viewers can view and send chat messages":
  // https://support.google.com/meet/answer/9308630
  says: () =>
    `Stream ${inCall(input)} LIVE to everyone the organisation lets watch; they may read its chat and write in it`,
});
