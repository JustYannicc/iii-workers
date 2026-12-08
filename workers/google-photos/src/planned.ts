// What a person can do in Google Photos that no function does yet. Each has its function under
// the name it will keep, which refuses with NotOffered: what is missing and the route planned,
// so a caller sees the gap instead of finding nothing.
import { Effect, Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction, implement } from "iii-effect";

import { note } from "./note.ts";
import { service } from "./service.ts";

/** The function's route is not built: Google's API lacks it, or connect cannot carry it yet. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals(["not_in_api", "needs_connect"]),
}) {
  override get message() {
    return this.why === "not_in_api"
      ? `Google's API does not offer ${this.capability}; planned route: ${this.route}.`
      : `${this.capability} waits on connect: ${this.route}.`;
  }
}

const BROWSER =
  "iii's browser worker on photos.google.com, signed in to the account in its profile";

interface Plan {
  readonly id: string;
  readonly capability: string;
  readonly route?: string;
  readonly why?: "not_in_api" | "needs_connect";
  readonly writes?: boolean;
}

const contractOf = (id: string, capability: string, write: boolean) =>
  defineFunction({
    ...(write ? writes : reads),
    description: `Not built yet: ${capability}. Fails with NotOffered, which names the planned route.`,
    error: NotOffered,
    id,
    input: Schema.Struct({ account: service.account }),
    output: Schema.Struct({}),
  });

const plans: {
  readonly contract: ReturnType<typeof contractOf>;
  readonly refusal: NotOffered;
}[] = [];

const plan = ({
  capability,
  id,
  route = BROWSER,
  why = "not_in_api",
  ...rest
}: Plan) => {
  const contract = contractOf(id, capability, rest.writes === true);
  plans.push({ contract, refusal: new NotOffered({ capability, route, why }) });
  return contract;
};

export const listLibrary = plan({
  capability: "browsing a person's whole library",
  id: "google-photos::library::list",
  route: `${BROWSER}; or a Google Takeout export the person starts`,
});

export const searchLibrary = plan({
  capability: "searching a person's library by people, places, things or text",
  id: "google-photos::library::search",
});

export const trashLibrary = plan({
  capability: "moving a person's photos to the trash or restoring them",
  id: "google-photos::library::trash",
  writes: true,
});

export const updateLibrary = plan({
  capability:
    "favouriting or archiving a person's photos, or changing their date, time or location",
  id: "google-photos::library::update",
  writes: true,
});

export const editLibrary = plan({
  capability: "editing a photo or video (crop, adjust, filters, Magic Eraser)",
  id: "google-photos::library::edit",
  writes: true,
});

export const listMyAlbums = plan({
  capability: "seeing a person's own albums and the albums shared with them",
  id: "google-photos::my-albums::list",
});

export const share = plan({
  capability:
    "sharing photos or albums by link or with people, and joining or leaving shared albums (Google took sharing out of the Library API on 31 March 2025)",
  id: "google-photos::sharing::share",
  writes: true,
});

export const listPeople = plan({
  capability: "the people and pets Google Photos recognises",
  id: "google-photos::people::list",
});

export const listMemories = plan({
  capability: "memories and highlights",
  id: "google-photos::memories::list",
});

export const createCreation = plan({
  capability: "making collages, animations and highlight videos",
  id: "google-photos::creations::create",
  writes: true,
});

export const orderPrints = plan({
  capability: "ordering prints and photo books",
  id: "google-photos::prints::order",
  writes: true,
});

export const updateSettings = plan({
  capability:
    "Google Photos settings such as partner sharing, face groups and memories",
  id: "google-photos::settings::update",
  writes: true,
});

export const downloadMedia = plan({
  capability: "downloading a photo or video",
  id: "google-photos::media::download",
  route:
    "bytes from base_url on lh3.googleusercontent.com, an origin of its own; connect's pending files change carries bytes from a service's one origin only",
  why: "needs_connect",
});

export const uploadItems = plan({
  capability: "uploading photos or videos",
  id: "google-photos::library-items::upload",
  route:
    "a raw-bytes upload with X-Goog-Upload headers, then mediaItems.batchCreate; connect's pending files change carries bytes but not per-request headers",
  why: "needs_connect",
  writes: true,
});

/** Every planned function, refusing with its route. */
export const plannedLive = plans.map(({ contract, refusal }) =>
  implement(contract, () =>
    note({ planned: contract.id }).pipe(Effect.andThen(Effect.fail(refusal)))
  )
);
