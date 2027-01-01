// One photo the person picked, as a picture a model sees. Google scales it down before it is sent;
// photos/picture writes it anew and decides what leaves. Nothing is stored.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { shown } from "photos/picture";
import { PICTURE_SIDE } from "photos/shapes";

import { viewMedia } from "./media-contract.ts";
import { mediaFile } from "./media-download.ts";

export const viewMediaLive = implement(viewMedia, (input) =>
  mediaFile({
    ...input,
    height: PICTURE_SIDE,
    source: "picked",
    type: "PHOTO",
    width: PICTURE_SIDE,
  }).pipe(Effect.flatMap(({ body }) => shown(body)))
);
