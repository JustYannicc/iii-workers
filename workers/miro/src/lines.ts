// The lines a person approves for what goes on a Miro board: the words, where they go, and that
// everyone on the board sees them.
import {
  approvalLine,
  cutName,
  cutSized,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";
import type { Said } from "person-approval/line";

/** The colours Miro has for a sticky note. */
export const COLORS = [
  "gray",
  "light_yellow",
  "yellow",
  "orange",
  "light_green",
  "green",
  "dark_green",
  "cyan",
  "light_pink",
  "pink",
  "violet",
  "red",
  "light_blue",
  "blue",
  "dark_blue",
  "black",
] as const;
type Color = (typeof COLORS)[number];

interface Put {
  readonly account?: string | undefined;
  readonly board_id: string;
  readonly board_name: string;
  readonly content: string;
  readonly frame_id?: string | undefined;
  readonly frame_title?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
}

const frameOf = ({ frame_id, frame_title }: Put) => {
  if (frame_id === undefined) {
    return nothing;
  }
  return frame_title === undefined
    ? line` in the frame ${exact(frame_id)}, which has no title`
    : line` in the frame ${cutName(frame_title)} (${exact(frame_id)})`;
};

const placeOf = (input: Put) => {
  const { x, y } = input;
  const at =
    x === undefined && y === undefined
      ? nothing
      : line` at ${x ?? 0}, ${y ?? 0}`;
  return line`${at}${frameOf(input)}`;
};

const putLine = (what: Said, input: Put) =>
  approvalLine(
    line`Put ${what} ${cutSized(input.content)} on the Miro board ${cutName(input.board_name)}${placeOf(input)}. Everyone on the board sees it`,
    { account: input.account, id: input.board_id }
  );

export const textLine = (input: Put) => putLine(own("the text"), input);

export const stickyNoteLine = (
  input: Put & { readonly color?: Color | undefined }
) =>
  putLine(
    input.color === undefined
      ? own("a sticky note saying")
      : line`a ${own(input.color)} sticky note saying`,
    input
  );
