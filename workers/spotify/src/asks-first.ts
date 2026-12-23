// How a function that runs without asking refuses what belongs to one that asks: before anything is
// sent, naming that one. Letting others open or change a playlist waits for the person's approval;
// the mark is fixed per function, so the two are apart.
import { Effect, Schema } from "effect";

const WHY = {
  collaborative: "others could then change the playlist",
  public: "anyone with the link could then open the playlist",
} as const;

export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  id: Schema.optionalKey(Schema.String).annotate({
    description: "The playlist; left out when the call makes a new one.",
  }),
  reason: Schema.Literals(["collaborative", "public"]),
}) {
  override get message() {
    return `Nothing was changed: ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

/** The function that lets others open or change a playlist. */
export const OPEN_UP = "spotify::playlists::open-up";

/** Refuses to let anyone in from a function that does not ask. */
export const opensToNobody = (
  opened: {
    readonly collaborative?: boolean | undefined;
    readonly public?: boolean | undefined;
  },
  playlist: { readonly id?: string } = {}
) => {
  if (opened.public !== true && opened.collaborative !== true) {
    return Effect.void;
  }
  return Effect.fail(
    new AsksFirst({
      ...playlist,
      function_id: OPEN_UP,
      reason: opened.public === true ? "public" : "collaborative",
    })
  );
};
