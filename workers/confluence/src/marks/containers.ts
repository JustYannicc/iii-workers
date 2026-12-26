// Whiteboards, databases, folders and smart links in a space's page tree: whoever sees their place
// sees them, and creating one can start automation at once.
import { address, exact, quoted, textAt, valueAt, whole } from "atlassian";
import type { LineOf } from "atlassian";

import { lacks } from "../lacks.ts";
import { asks } from "../names/reads.ts";
import {
  parentTitle,
  read,
  spaceOfId,
  titled,
  under,
} from "../names/things.ts";
import type { Kind } from "../names/things.ts";
import { leaving, the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

type Place = Pick<LineOf<"parent" | "space">, "most" | "name" | "text">;
const inPlace = ({ most, name, text }: Place) =>
  `in ${whole(name("space"))}${text("body.parentId") === "" ? " at its top level" : ` under ${quoted(name("parent"), most)}`}`;
const place = { parent: parentTitle(), space: spaceOfId() };
const SAID = ["body.parentId", "body.spaceId", "body.title"];

const creating = (what: string) => (call: LineOf<"parent" | "space">) =>
  `Create the ${what} ${quoted(call.text("body.title"), call.most)} ${inPlace(call)}, ${valueAt(call.given, "private") === true ? "for you alone" : "for everyone who sees that"}`;
const SEEN =
  "Whoever sees its place sees it, and automation can start from it.";
const aTitle = lacks("body.title", "has to be the title");

const deleting = (kind: Kind, what: string) =>
  ({
    asks: asks({
      names: { ...titled(read(kind)), under: under(kind) },
      said: ["id"],
      says: (call) =>
        `Move ${the(what, call)} to the trash${leaving(textAt(call.given, "names", "under") ?? "")}`,
    }),
    mark: "sends",
    why: "Takes it from everyone, and can show others what was under it.",
  }) as const;

export const containers: ConfluenceMarks = {
  "api::create-database": {
    asks: asks({
      names: place,
      said: [...SAID, "private"],
      says: creating("empty database"),
    }),
    mark: "sends",
    refusedFor: aTitle,
    why: SEEN,
  },
  "api::create-folder": {
    asks: asks({ names: place, said: SAID, says: creating("folder") }),
    mark: "sends",
    refusedFor: aTitle,
    why: "Whoever sees its place sees it.",
  },
  "api::create-smart-link": {
    asks: asks({
      also: { "body.embedUrl": address("to") },
      names: place,
      said: SAID,
      says: creating("link"),
    }),
    mark: "sends",
    refusedFor: (given) =>
      aTitle(given) ?? lacks("body.embedUrl", "has to be the address")(given),
    why: SEEN,
  },
  "api::create-whiteboard": {
    asks: asks({
      also: {
        "body.locale": exact("in the language"),
        "body.templateKey": exact("from the template"),
      },
      names: place,
      said: [...SAID, "private"],
      says: creating("whiteboard"),
    }),
    mark: "sends",
    refusedFor: aTitle,
    why: SEEN,
  },
  "api::delete-database": deleting("database", "database"),
  "api::delete-folder": deleting("folder", "folder"),
  "api::delete-smart-link": deleting("smart-link", "link"),
  "api::delete-whiteboard": deleting("whiteboard", "whiteboard"),
};
