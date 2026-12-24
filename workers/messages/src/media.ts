// What a search's `media` filter means, for the store and for a backend that searches by itself.
import type { Message } from "./model.ts";
import type { SearchInput } from "./operations.ts";

type Media = NonNullable<typeof SearchInput.Type.media>;
type Kind = Exclude<Media, "any">;

const LINK = /https?:\/\//iu;
const KIND_OF = {
  audio: "file",
  file: "file",
  image: "image",
  sticker: "image",
  video: "video",
  voice: "file",
} as const satisfies Record<string, Kind>;

/** The kinds of media a message has. */
export const mediaIn = (message: Message): ReadonlySet<Kind> => {
  const kinds = new Set<Kind>(
    message.attachments.map((each) => KIND_OF[each.kind])
  );
  if (message.text !== undefined && LINK.test(message.text)) {
    kinds.add("link");
  }
  return kinds;
};

/** Whether a search for `media` finds this message; every message when it names none. */
export const hasMedia = (message: Message, media: Media | undefined) => {
  if (media === undefined) {
    return true;
  }
  const kinds = mediaIn(message);
  return media === "any" ? kinds.size > 0 : kinds.has(media);
};
