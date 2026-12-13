// The handlers of what no route reaches yet: each fails with NotOffered, naming what is missing
// and the route planned, so a caller learns of the gap instead of meeting silence. A write says why
// in its contract (`refuses`) and is served by person-approval's `refusing`; a read, which takes no
// `refuses`, by `refuse`. When a route is built, `refuses` goes and the handler here changes.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";

import type { LibraryFailure } from "./library-shapes.ts";
import { note } from "./note.ts";
import {
  createCreation,
  deleteAlbum,
  describeDeleteAlbum,
  describeJoinSharedAlbum,
  describeLeaveSharedAlbum,
  describeOrderPrints,
  describeShare,
  describeUpdateMyAlbum,
  describeUpdateSettings,
  downloadMedia,
  editLibrary,
  joinSharedAlbum,
  leaveSharedAlbum,
  listMemories,
  listMyAlbums,
  listPeople,
  NotOffered,
  orderPrints,
  share,
  trashLibrary,
  updateLibrary,
  updateMyAlbum,
  updateSettings,
} from "./planned-contracts.ts";

/** The route to what a person's library shows on the web, which Google's API does not reach. */
export const WEB_SESSION =
  "Google Photos' own pages at photos.google.com, signed in as the person, through the shared web-sessions route that connect holds the sign-in for; the function's contract stays as it is";

/** A refusal, for person-approval's `refusing` or a read's handler: what it would do, and the route. */
const notOffered =
  (
    capability: string,
    route = WEB_SESSION,
    why: "not_in_api" | "needs_connect" = "not_in_api"
  ) =>
  () =>
    new NotOffered({ capability, route, why });

/** A read's handler: a read takes no `refuses`, so this serves it, reaching nothing. */
const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof LibraryFailure.Type>,
  capability: string
) =>
  implement(contract, () =>
    note({ planned: contract.id }).pipe(
      Effect.andThen(Effect.fail(notOffered(capability)()))
    )
  );

/** The wide event's field for a refused write, beside why (`refused`). */
const plannedNote = (id: string) => () => Effect.succeed({ planned: id });

// ISO 4217's minor units, where they are not 2: the decimals of the unit `amount` counts in.
// Display data (Intl's) differs for some (HUF, IDR, IQD), so it is not used.
const MINOR_UNITS = new Map<string, number>([
  ...[
    "BIF",
    "CLP",
    "DJF",
    "GNF",
    "ISK",
    "JPY",
    "KMF",
    "KRW",
    "PYG",
    "RWF",
    "UGX",
    "UYI",
    "VND",
    "VUV",
    "XAF",
    "XOF",
    "XPF",
  ].map((code): [string, number] => [code, 0]),
  ...["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"].map(
    (code): [string, number] => [code, 3]
  ),
  ...["CLF", "UYW"].map((code): [string, number] => [code, 4]),
]);

/**
 * An amount in its currency's smallest unit as the person reads it, with ISO 4217's decimals:
 * 2550 EUR is 25.50 EUR, 5000 JPY is 5000 JPY, 1500 KWD is 1.500 KWD.
 */
const amountOf = (total: {
  readonly amount: number;
  readonly currency: string;
}) => {
  const digits = MINOR_UNITS.get(total.currency) ?? 2;
  return `${(total.amount / 10 ** digits).toFixed(digits)} ${total.currency}`;
};

/** A few ids as a person reads them in one line: the first three, and how many more. */
const someIds = (ids: readonly string[]) =>
  ids.length > 3
    ? `${ids.slice(0, 3).join(", ")} and ${ids.length - 3} more`
    : ids.join(", ");

/** Each setting a call changes, with its new value. */
const settingChanges = (input: {
  readonly face_groups?: boolean;
  readonly memories?: boolean;
  readonly partner?: string | null;
}) => [
  ...(input.partner === undefined
    ? []
    : [
        input.partner === null
          ? "stopping partner sharing"
          : `sharing the library with ${input.partner} as a partner`,
      ]),
  ...(input.face_groups === undefined
    ? []
    : [`face groups ${input.face_groups ? "on" : "off"}`]),
  ...(input.memories === undefined
    ? []
    : [`memories ${input.memories ? "on" : "off"}`]),
];

export const plannedLive = [
  implement(
    trashLibrary,
    refusing(
      trashLibrary,
      notOffered("moving a person's photos to the trash or restoring them"),
      plannedNote(trashLibrary.id)
    )
  ),
  implement(
    updateLibrary,
    refusing(
      updateLibrary,
      notOffered(
        "favouriting or archiving a person's photos, or changing their date, time or location"
      ),
      plannedNote(updateLibrary.id)
    )
  ),
  implement(
    editLibrary,
    refusing(
      editLibrary,
      notOffered("editing a photo (rotate, crop, filters)"),
      plannedNote(editLibrary.id)
    )
  ),
  refuse(
    listMyAlbums,
    "seeing a person's own albums and the albums shared with them"
  ),
  implement(
    updateMyAlbum,
    refusing(
      updateMyAlbum,
      () =>
        new NotOffered({
          capability:
            "changing a person's own albums (the Library API changes only albums this app made)",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  implement(
    deleteAlbum,
    refusing(
      deleteAlbum,
      () =>
        new NotOffered({
          capability:
            "deleting an album (the Library API deletes none, not even this app's)",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  implement(
    share,
    refusing(
      share,
      () =>
        new NotOffered({
          capability:
            "sharing photos or albums (Google took sharing out of the Library API on 31 March 2025)",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  implement(
    joinSharedAlbum,
    refusing(
      joinSharedAlbum,
      () =>
        new NotOffered({
          capability:
            "joining a shared album (taken out of the Library API on 31 March 2025)",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  implement(
    leaveSharedAlbum,
    refusing(
      leaveSharedAlbum,
      () =>
        new NotOffered({
          capability:
            "leaving a shared album (taken out of the Library API on 31 March 2025)",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  refuse(listPeople, "the people and pets Google Photos recognises"),
  refuse(listMemories, "memories and highlights"),
  implement(
    createCreation,
    refusing(
      createCreation,
      notOffered("making collages, animations and highlight videos"),
      plannedNote(createCreation.id)
    )
  ),
  implement(
    orderPrints,
    refusing(
      orderPrints,
      () =>
        new NotOffered({
          capability: "ordering prints and photo books",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  implement(
    updateSettings,
    refusing(
      updateSettings,
      () =>
        new NotOffered({
          capability:
            "Google Photos settings such as partner sharing, face groups and memories",
          route: WEB_SESSION,
          why: "not_in_api",
        })
    )
  ),
  implementDescription(describeShare, (input) => {
    const what =
      input.album_id === undefined
        ? `${input.item_ids?.length ?? 0} photos (${someIds(input.item_ids ?? [])})`
        : `the album ${input.album_id}`;
    const to = [
      ...(input.with ?? []),
      ...(input.link === true ? ["anyone with the link"] : []),
    ];
    return `Share ${what} of Google account ${input.account ?? "default"} with ${to.join(", ")}`;
  }),
  implementDescription(
    describeOrderPrints,
    (input) =>
      `Order ${input.product.replace("_", " ")}${input.size === undefined ? "" : ` (${input.size})`} of ${input.item_ids.length} photos from Google account ${input.account ?? "default"}, paying at most ${amountOf(input.max_total)}`
  ),
  implementDescription(
    describeDeleteAlbum,
    (input) =>
      `Delete the album ${input.id} of Google account ${input.account ?? "default"}, its photos staying in the library; its members lose it too`
  ),
  implementDescription(
    describeJoinSharedAlbum,
    (input) =>
      `Join the shared album at ${input.link} as Google account ${input.account ?? "default"}, which its owner and members see`
  ),
  implementDescription(
    describeLeaveSharedAlbum,
    (input) =>
      `Leave the shared album ${input.id} of Google account ${input.account ?? "default"}, which its owner and members see`
  ),
  implementDescription(describeUpdateMyAlbum, (input) => {
    const changes = [
      ...(input.title === undefined ? [] : [`renaming it "${input.title}"`]),
      ...(input.add_item_ids === undefined
        ? []
        : [`adding ${someIds(input.add_item_ids)}`]),
      ...(input.remove_item_ids === undefined
        ? []
        : [`removing ${someIds(input.remove_item_ids)}`]),
    ];
    return `Change the album ${input.id} of Google account ${input.account ?? "default"}, which its members see: ${changes.join(", ")}`;
  }),
  implementDescription(describeUpdateSettings, (input) => {
    const changes = settingChanges(input);
    return `Change Google Photos settings of account ${input.account ?? "default"}: ${changes.length === 0 ? "nothing" : changes.join(", ")}`;
  }),
  implement(
    downloadMedia,
    refusing(
      downloadMedia,
      notOffered(
        "downloading a photo or video",
        "the item's bytes, on lh3.googleusercontent.com, an origin of its own; connect carries files only to and from a service's one origin",
        "needs_connect"
      ),
      plannedNote(downloadMedia.id)
    )
  ),
];
