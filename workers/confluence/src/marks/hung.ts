// What hangs on pages and spaces: files, labels, and who watches. Others see a file or a label where
// they read the page, and whoever is made to watch is mailed from then on.
import { exact, quoted, textAt, valueAt, whole, words } from "atlassian";
import type { Given, LineOf } from "atlassian";

import { kept } from "../before.ts";
import {
  changesNothing,
  firstOf,
  holdsFields,
  lacks,
  only,
  sameId,
} from "../lacks.ts";
import { asks, idAt } from "../names/reads.ts";
import type { Reads } from "../names/reads.ts";
import { fileNames } from "../names/talk.ts";
import {
  inSpace,
  placeAt,
  readAny,
  spaceAround,
  spaceOfKey,
  titled,
} from "../names/things.ts";
import { files, hasOnly, labels } from "../shows.ts";
import { the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";
import { APPS } from "./talk.ts";

const mail = (given: Given) =>
  textAt(given, "form", "minorEdit") === "true"
    ? "with no mail"
    : "mailing who watches it";
const uploading = {
  also: { files, "form.comment": words("noting") },
  refusedFor: firstOf(
    lacks("files", "has to hold a file"),
    lacks("form.minorEdit", 'has to be "true", for no mail, or "false"'),
    only("form.minorEdit", "true", "false"),
    only("status", "current", "draft")
  ),
  why: "Others can open the file, and automation can start from it.",
};
const attaching = (replaces: string) =>
  ({
    asks: asks({
      also: uploading.also,
      names: titled(readAny()),
      said: ["form.minorEdit", "id", "status"],
      says: (call) =>
        `Attach to ${the(call.text("status") === "draft" ? "draft of" : "page or post", call)}${replaces}, ${mail(call.given)}, for everyone who sees it, unseen here`,
    }),
    mark: "sends",
    refusedFor: uploading.refusedFor,
    why: uploading.why,
  }) as const;

const PEOPLE_BY_ID = "name them by accountId";
const NAMED_OTHERWISE = { key: PEOPLE_BY_ID, username: PEOPLE_BY_ID };
/** Making somebody watch, or no longer: they are mailed from then on, or hear nothing more. */
const watching = (
  starts: boolean,
  field: string,
  what: (call: LineOf<string>) => string,
  names: Readonly<Record<string, Reads>>,
  forOneself: string
) =>
  ({
    asks: asks<string>({
      names,
      said: ["accountId", field],
      givesNothing: () => !starts,
      says: (call) => {
        const who = call.holder(call.text("accountId"));
        return starts
          ? `Make ${who} watch ${what(call)}. Confluence mails them about it from then on`
          : `Stop ${who} watching ${what(call)}. Confluence no longer mails them about it`;
      },
    }),
    mark: "sends",
    refusedFor: lacks("accountId", `has to say who: ${forOneself}`),
    why: starts
      ? "Confluence mails that person from then on."
      : "Somebody stops hearing of what they followed.",
    without: NAMED_OTHERWISE,
  }) as const;
const aThing = [
  "contentId",
  (call: LineOf<string>) => the("item", call),
  titled(readAny("contentId"), ["contentId"]),
  "confluence::pages::watch and ::unwatch are for the person alone",
] as const;
const aLabel = [
  "labelName",
  (call: LineOf<string>) => `the label ${whole(call.text("labelName"))}`,
  {},
  "confluence::labels::watch and ::unwatch are for the person alone",
] as const;
const aSpace = [
  "spaceKey",
  (call: LineOf<string>) => `the space ${whole(call.name("space"))}`,
  { space: spaceOfKey() },
  "confluence::spaces::watch and ::unwatch are for the person alone",
] as const;

const labelled = { ...titled(readAny()) };
const unlabelling = (field: string) =>
  ({
    asks: asks({
      names: labelled,
      said: [field, "id"],
      says: (call) =>
        `Take the label ${whole(call.text(field))} off ${the("item", call)}`,
    }),
    mark: "sends",
    refusedFor: lacks(field, "has to name the label"),
    why: "Lists others read are made of labels.",
  }) as const;

export const hung: ConfluenceMarks = {
  "api-v1::add-content-watcher": watching(true, ...aThing),
  "api-v1::add-label-watcher": watching(true, ...aLabel),
  "api-v1::add-labels-to-content": {
    asks: asks({
      also: { body: labels },
      names: labelled,
      said: ["id"],
      says: (call) => `Label ${the("item", call)} for everyone`,
    }),
    mark: "sends",
    refusedFor: lacks("body", "has to name the labels"),
    why: "Others see and watch labels, and automation can start from one.",
  },
  "api-v1::add-labels-to-space": {
    asks: asks({
      also: { body: labels },
      names: { space: spaceOfKey() },
      said: ["spaceKey"],
      says: ({ name }) =>
        `Label the space ${whole(name("space"))} for everyone`,
    }),
    mark: "sends",
    refusedFor: lacks("body", "has to name the labels"),
    why: "Others find spaces by their labels.",
  },
  "api-v1::add-space-watcher": watching(true, ...aSpace),
  "api-v1::create-attachment": attaching(""),
  "api-v1::create-or-update-attachments": attaching(
    ", over files of the same names"
  ),
  "api-v1::delete-label-from-space": {
    asks: asks({
      also: { prefix: exact("of the kind") },
      names: { space: spaceOfKey() },
      said: ["name", "spaceKey"],
      says: (call) =>
        `Take the label ${whole(call.text("name"))} off the space ${whole(call.name("space"))}`,
    }),
    mark: "sends",
    why: "Others find spaces by their labels.",
  },
  "api-v1::remove-content-watcher": watching(false, ...aThing),
  "api-v1::remove-label-from-content": unlabelling("label"),
  "api-v1::remove-label-from-content-using-query-parameter":
    unlabelling("name"),
  "api-v1::remove-label-watcher": watching(false, ...aLabel),
  "api-v1::remove-space-watch": watching(false, ...aSpace),
  "api-v1::update-attachment-data": {
    asks: asks({
      also: uploading.also,
      names: {
        ...titled(readAny()),
        file: fileNames("attachmentId").file,
      },
      said: ["attachmentId", "form.minorEdit", "id"],
      says: (call) =>
        `Replace the file ${whole(call.name("file"))} on ${the("page or post", call)}, ${mail(call.given)}, unseen here`,
    }),
    mark: "sends",
    refusedFor: uploading.refusedFor,
    why: uploading.why,
  },
  "api-v1::update-attachment-properties": {
    asks: asks({
      also: {
        "body.metadata.mediaType": exact("typed"),
        "body.title": exact("named"),
        "body.version": (value) => {
          const number = textAt(value, "number");
          const when = textAt(value, "when");
          return hasOnly(value, ["minorEdit", "number", "when"]) &&
            number !== undefined
            ? `as version ${whole(number)}${textAt(value, "minorEdit") === "true" ? ", a minor one" : ""}${when === undefined ? "" : `, dated ${whole(when)}`}`
            : undefined;
        },
      },
      names: {
        ...titled(readAny()),
        file: fileNames("attachmentId", ["attachmentId", "body.id"]).file,
        target: placeAt("body.container.id", () => false),
        targetSpace: spaceAround("body.container.id", readAny()),
      },
      said: ["attachmentId", "body.container", "body.id", "body.type", "id"],
      says: (call) =>
        `Change the file ${whole(call.name("file"))} on ${the("page or post", call)}${call.name("target") === "" ? "" : `, moving it to the ${call.text("body.container.type")} ${quoted(call.name("target"), call.most)}${inSpace(call.name("targetSpace"))} for whoever sees that`}`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { id: idAt(given, "attachmentId") },
          path: `${at.v2}/attachments/{id}`,
        }),
      ["title", "mediaType", "comment", "pageId", "blogPostId", "version"]
    ),
    mark: "sends",
    refusedFor: firstOf(
      sameId("attachmentId", "body.id"),
      only("body.type", "attachment"),
      holdsFields("body.container", "body.metadata", "body.version"),
      changesNothing("body.container", "body.metadata.mediaType", "body.title"),
      (given) => {
        const to = valueAt(given, "body", "container");
        return to === undefined ||
          (hasOnly(to, ["id", "type"]) &&
            textAt(to, "id") !== undefined &&
            ["blogpost", "page"].includes(textAt(to, "type") ?? ""))
          ? undefined
          : "body.container has to be { id, type }, a page or a blogpost";
      }
    ),
    why: "Others open the file, and moving it changes who can.",
    without: {
      "body.extensions": APPS,
      "body.status": "deleting a file is confluence::api::delete-attachment",
    },
  },
  "api::delete-attachment": {
    asks: asks({
      names: fileNames("id"),
      said: ["id", "purge"],
      says: (call) => {
        const file = `the file ${whole(call.name("file"))} on ${quoted(call.name("on"), call.most)} in ${whole(call.name("space"))}`;
        return valueAt(call.given, "purge") === true
          ? `Delete FOR GOOD, out of the trash, ${file}, with every version`
          : `Move ${file} to the trash, from where a space admin can bring it back`;
      },
    }),
    mark: "sends",
    why: "Takes a file from everyone who sees the page.",
  },
};
