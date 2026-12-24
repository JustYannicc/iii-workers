// The handlers of what the photos backend contract does not carry (planned-contracts.ts): each
// refuses with NotOffered (`not_in_contract`), naming a library's own function that may do it. A
// write, the person's own or in their name, is served by person-approval's `refusing`, which
// answers the refusal and does nothing else, so no allow is asked for, or spent on, a call that
// cannot run.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";

import {
  deleteAlbum,
  deleteForGood,
  describeDeleteAlbum,
  describeDeleteForGood,
  describeEmptyTrash,
  describeJoinSharedAlbum,
  describeLeaveSharedAlbum,
  describePartnerSharing,
  describeRenameAlbum,
  describeShare,
  edit,
  emptyTrash,
  getOriginal,
  joinSharedAlbum,
  leaveSharedAlbum,
  listFavourites,
  listMemories,
  listPeople,
  renameAlbum,
  searchPlaces,
  setPartnerSharing,
  share,
  trash,
  update,
} from "./planned-contracts.ts";
import { NotOffered } from "./shapes.ts";

/** A library's own pages, for what Google Photos' API has no function for. */
const WEB =
  "for Google Photos, photos.google.com in a signed-in web session (web-sessions)";

/** The route for a capability: a library's own function, or its own pages. */
const own = (googleFunction: string | undefined) =>
  googleFunction === undefined
    ? `a library's own pages: ${WEB}`
    : `a library's own function, such as ${googleFunction} for Google Photos`;

const notOffered = (capability: string, googleFunction?: string) =>
  new NotOffered({
    capability,
    route: own(googleFunction),
    why: "not_in_contract",
  });

/** A read the contract does not carry: it refuses, reaching nothing (a read takes no `refuses`). */
const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotOffered>,
  capability: string,
  googleFunction?: string
) =>
  implement(contract, () =>
    Effect.fail(notOffered(capability, googleFunction))
  );

export const plannedLive = [
  refuse(
    getOriginal,
    "a photo's original file",
    "google-photos::media::download"
  ),
  refuse(listFavourites, "listing favourites"),
  refuse(searchPlaces, "searching photos by place"),
  refuse(
    listPeople,
    "the people and pets in photos",
    "google-photos::people::list"
  ),
  refuse(listMemories, "memories", "google-photos::memories::list"),
  // The person's own library: person-approval's refusing answers until a library carries it.
  implement(
    trash,
    refusing(trash, () =>
      notOffered("moving photos to the trash", "google-photos::library::trash")
    )
  ),
  // For good: person-approval's refusing answers until a library carries it.
  implement(
    deleteForGood,
    refusing(deleteForGood, () => notOffered("deleting photos for good"))
  ),
  implement(
    emptyTrash,
    refusing(emptyTrash, () => notOffered("emptying the trash"))
  ),
  implement(
    update,
    refusing(update, () =>
      notOffered("changing a photo's details", "google-photos::library::update")
    )
  ),
  implement(
    edit,
    refusing(edit, () =>
      notOffered("editing a photo", "google-photos::library::edit")
    )
  ),
  // Its members see it as the person: person-approval's refusing answers until a library carries it.
  implement(
    renameAlbum,
    refusing(renameAlbum, () =>
      notOffered("renaming an album", "google-photos::my-albums::update")
    )
  ),
  // Its members see it as the person: person-approval's refusing answers until a library carries it.
  implement(
    deleteAlbum,
    refusing(deleteAlbum, () =>
      notOffered("deleting an album", "google-photos::albums::delete")
    )
  ),
  // Sends as the person: person-approval's refusing answers until a library carries it.
  implement(
    joinSharedAlbum,
    refusing(joinSharedAlbum, () =>
      notOffered("joining a shared album", "google-photos::shared-albums::join")
    )
  ),
  // Sends as the person: person-approval's refusing answers until a library carries it.
  implement(
    leaveSharedAlbum,
    refusing(leaveSharedAlbum, () =>
      notOffered(
        "leaving a shared album",
        "google-photos::shared-albums::leave"
      )
    )
  ),
  // Sends as the person: person-approval's refusing answers until a library carries it.
  implement(
    share,
    refusing(share, () =>
      notOffered("sharing photos or an album", "google-photos::sharing::share")
    )
  ),
  // Sends as the person: person-approval's refusing answers until a library carries it.
  implement(
    setPartnerSharing,
    refusing(setPartnerSharing, () =>
      notOffered("partner sharing", "google-photos::settings::update")
    )
  ),
  implementDescription(
    describeDeleteForGood,
    (input) =>
      `Delete ${input.photo_ids.length === 1 ? "one photo" : `${input.photo_ids.length} photos`} for good, past the trash: ${input.photo_ids.slice(0, 3).join(", ")}${input.photo_ids.length > 3 ? " and more" : ""}`
  ),
  implementDescription(
    describeEmptyTrash,
    (input) =>
      `Empty the trash of ${input.library ?? "the default library"}: everything in it is deleted for good`
  ),
  implementDescription(describeShare, (input) => {
    const what =
      input.album_id === undefined
        ? `${input.photo_ids?.length ?? 0} photos (${(input.photo_ids ?? []).slice(0, 3).join(", ")}${(input.photo_ids?.length ?? 0) > 3 ? " and more" : ""})`
        : `the album ${input.album_id}`;
    return `Share ${what} with ${input.with.join(", ")}`;
  }),
  implementDescription(
    describeJoinSharedAlbum,
    (input) =>
      `Join the shared album at ${input.link} in ${input.library ?? "the default library"}, which its owner and members see`
  ),
  implementDescription(
    describeLeaveSharedAlbum,
    (input) =>
      `Leave the shared album ${input.album_id}, which its owner and members see`
  ),
  implementDescription(
    describeRenameAlbum,
    (input) =>
      `Rename the album ${input.album_id} to "${input.title}", which its members see`
  ),
  implementDescription(
    describeDeleteAlbum,
    (input) =>
      `Delete the album ${input.album_id}, its photos staying in the library; its members lose it too`
  ),
  implementDescription(describePartnerSharing, (input) =>
    input.partner === null
      ? `Stop partner sharing of ${input.library ?? "the default library"}`
      : `Share ${input.library ?? "the default library"} with ${input.partner} as a partner${input.from === undefined ? "" : ` from ${input.from}`}`
  ),
] as const;
