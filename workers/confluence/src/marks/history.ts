// A page's versions and the status it shows, both of which its history keeps as versions.
import { exact, one, textAt, whole, wholeId, words } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { whatItIs } from "../before.ts";
import { firstOf, lacks, only } from "../lacks.ts";
import { asks, idAt, known, text } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import { placeOf, readAny, titled } from "../names/things.ts";
import { service } from "../service.ts";
import { MAILS, VIEWS, isYes, the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const State = Schema.Struct({
  contentState: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ name: text }))
  ),
});
const stateNow = whatItIs((at, given) =>
  at.send({
    method: "GET",
    params: { id: idAt(given, "id") },
    path: `${at.v1}/content/{id}/state`,
    query: { status: textAt(given, "status") },
  })
);
const statusLozenge = one({
  description:
    'The name of the status it shows now (contentState.name of confluence::api-v1::get-content-state), or "none".',
  of: [],
  read: (given: Given, at: Site) =>
    stateNow(given, at).pipe(
      service.as(Schema.NullOr(State)),
      Effect.map((now) => {
        const state = now?.contentState;
        return state === null || state === undefined
          ? "none"
          : known(state.name);
      })
    ),
});

const versionDay = one({
  description:
    "When that version was made: createdAt of confluence::api::get-page-version-details or get-blog-post-version-details.",
  of: [],
  read: (given: Given, at: Site) => {
    const version =
      textAt(given, "versionNumber") ??
      textAt(given, "body", "params", "versionNumber") ??
      "";
    const id = idAt(given, "id");
    return placeOf(at, id).pipe(
      Effect.flatMap((place) =>
        place === "pages" || place === "blogposts"
          ? at
              .send({
                method: "GET",
                params: { id, place, version },
                path: `${at.v2}/{place}/{id}/versions/{version}`,
              })
              .pipe(
                service.as(Schema.Struct({ createdAt: text })),
                Effect.map(({ createdAt }) => known(createdAt))
              )
          : Effect.succeed(undefined)
      )
    );
  },
});

const versionNow = one({
  description: "The number of the version it has now, which this replaces.",
  of: [],
  read: (given: Given, at: Site) =>
    readAny()(at, given).pipe(
      Effect.map((thing) => known(thing?.version?.number)?.toString())
    ),
});

export const history: ConfluenceMarks = {
  "api-v1::delete-content-version": {
    asks: asks({
      names: { ...titled(readAny()), day: versionDay },
      said: ["id", "versionNumber"],
      says: (call) =>
        `Delete FOR GOOD the old version ${wholeId(call.text("versionNumber"))} of ${whole(call.name("day"))} from ${the("page or post", call)}`,
    }),
    mark: "sends",
    why: "Takes a part of the history from everyone, with no way back.",
  },
  "api-v1::remove-content-state": {
    asks: asks({
      names: { ...titled(readAny()), now: statusLozenge },
      said: ["id", "status"],
      says: (call) =>
        `Take the status ${whole(call.name("now"))} off ${the(call.text("status") === "draft" ? "draft of" : "page or post", call)}, as a new version`,
    }),
    before: stateNow,
    mark: "sends",
    refusedFor: only("status", "current", "draft"),
    why: "Everyone sees the status, and automation can start from it.",
  },
  "api-v1::restore-content-version": {
    asks: asks({
      also: { "body.params.message": words("noting") },
      names: { ...titled(readAny()), day: versionDay, now: versionNow },
      said: [
        "body.operationKey",
        "body.params.restoreTitle",
        "body.params.versionNumber",
        "id",
      ],
      says: (call) =>
        `Put ${the("page or post", call)} back from version ${wholeId(call.name("now"))} to ${wholeId(call.text("body.params.versionNumber"))} of ${whole(call.name("day"))}, ${isYes(call.given, "body", "params", "restoreTitle") ? "its title too" : "keeping its title"}, ${MAILS}, and may tell whoever the old text mentions`,
    }),
    mark: "sends",
    refusedFor: only("body.operationKey", "restore"),
    why: "Everyone reads the old text again, and who watches it is mailed.",
    without: VIEWS,
  },
  "api-v1::set-content-state": {
    asks: asks({
      also: { "body.color": exact("coloured") },
      names: { ...titled(readAny()), now: statusLozenge },
      said: ["body.name", "id", "status"],
      says: (call) =>
        `Change the status of ${the(call.text("status") === "draft" ? "draft of" : "page or post", call)} from ${whole(call.name("now"))} to ${whole(call.text("body.name"))}, as a new version`,
    }),
    before: stateNow,
    mark: "sends",
    refusedFor: firstOf(
      lacks("body.name", "has to be the status"),
      lacks("body.color", "has to be its colour"),
      only("status", "current", "draft")
    ),
    why: "Everyone sees the status, and automation can start from it.",
    without: {
      "body.id": "a number tells the person nothing: give name and color",
    },
  },
};
