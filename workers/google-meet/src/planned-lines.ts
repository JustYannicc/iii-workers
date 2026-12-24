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
  says: () =>
    `Throw the participant ${whole(input.participant_id)} out of ${inCall(input)}`,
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
  says: ({ most }) =>
    `Write ${quoted(input.text, most)} to everyone in ${inCall(input)}`,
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
  recording: "recording",
  smart_notes: "Gemini's notes",
  transcript: "transcript",
};

export const stopLine = (input: InCall & { readonly what: What }): Line => ({
  account: input.account,
  says: () =>
    `Stop the ${STOPS[input.what]} of ${inCall(input)} for everyone: what is said from then on is not kept`,
});

export const pollLine = (
  input: InCall & {
    readonly options: readonly string[];
    readonly question: string;
  }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Ask everyone in ${inCall(input)} ${quoted(input.question, most)}, to choose from ${input.options.map((each) => quoted(each, most)).join(", ")}`,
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
  says: ({ people }) =>
    `Send the people in ${inCall(input)} to breakout rooms${input.minutes === undefined ? "" : ` for ${input.minutes} min`}: ${people}`,
});

export const streamLine = (input: InCall): Line => ({
  account: input.account,
  says: () =>
    `Stream ${inCall(input)} LIVE to everyone the organisation lets watch`,
});
