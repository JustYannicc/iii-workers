import type { Answer } from "connect/testing";
// Drive for the local proof (packages/google-suite/live/stand-in.ts): a few made-up files per
// account, answered in the shapes Drive documents, with the refusals the worker has to live with.
//
//   III_URL=ws://127.0.0.1:49364 node packages/google-suite/live/stand-in.ts workers/google-drive/live/fake.ts
import { Predicate } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { ACCOUNT } from "./fake-account.ts";
import { contentOf, uploaded } from "./fake-bytes.ts";
import { changesOf, logChanges, standing } from "./fake-changes.ts";
import { DRIVES, EXPORTS, list, resource, ROOT } from "./fake-files.ts";
import type { Stored } from "./fake-files.ts";
import { bodyOf, error, notFound, ok, routed } from "./fake-kit.ts";
import type { Request } from "./fake-kit.ts";
import { APPROVALS_AND_COMMENTS, REPLIES } from "./fake-review.ts";
import { SHARING } from "./fake-sharing.ts";
import { VERSIONS } from "./fake-versions.ts";

const ROUTES = [
  ...SHARING,
  ...APPROVALS_AND_COMMENTS,
  ...REPLIES,
  ...VERSIONS,
  ...ACCOUNT,
];
const others = (request: Request) => routed(ROUTES, request);

const now = () => new Date().toISOString();

let made = 0;
const newId = (prefix: string) => {
  made += 1;
  return `${prefix}${String(made).padStart(20, "0")}`;
};

const textOf = (value: unknown) =>
  typeof value === "string" ? value : undefined;

// A new file from what a create sent: metadata only.
const created = (given: Record<string, unknown>): Stored => ({
  content: "",
  createdTime: now(),
  id: newId("1New"),
  mimeType: textOf(given.mimeType) ?? "application/octet-stream",
  modifiedTime: now(),
  name: textOf(given.name) ?? "Untitled",
  parents: Array.isArray(given.parents) ? given.parents.map(String) : ["root"],
  ...(Predicate.hasProperty(given.shortcutDetails, "targetId")
    ? { target: String(given.shortcutDetails.targetId) }
    : {}),
});

// https://developers.google.com/workspace/drive/api/guides/manage-uploads
const uploadTo = (request: Request, files: Stored[]): Answer | undefined => {
  const match =
    /^\/upload\/drive\/v3\/files(?:\/(?<id>[A-Za-z0-9_-]+))?$/u.exec(
      request.path
    );
  if (match === null) {
    return undefined;
  }
  const { bytes, meta, type } = uploaded(request);
  const fields: Record<string, unknown> = meta;
  const id = match.groups?.id;
  const replacing = files.find((each) => each.id === id);
  if (id !== undefined && replacing === undefined) {
    return notFound(`File ${id}`);
  }
  const file = replacing ?? {
    ...created(fields),
    mimeType: textOf(fields.mimeType) ?? type,
  };
  Object.assign(file, {
    content: bytes.toString("utf-8"),
    modifiedTime: now(),
    name: textOf(fields.name) ?? file.name,
  });
  if (replacing === undefined) {
    files.push(file);
  }
  return ok(resource(file));
};

// Creating, changing, copying and deleting, as JSON: no bytes.
const write = (request: Request, files: Stored[]): Answer | undefined => {
  const { method, path, query = {} } = request;
  const given = bodyOf(request);
  if (method === "POST" && path === "/drive/v3/files") {
    const file = created(given);
    files.push(file);
    return ok(resource(file));
  }
  const upload = uploadTo(request, files);
  if (upload !== undefined) {
    return upload;
  }
  if (method === "DELETE" && path === "/drive/v3/files/trash") {
    files.splice(
      0,
      files.length,
      ...files.filter((file) => file.trashed !== true)
    );
    return { body: null, status: 204 };
  }
  const [, id, copying] =
    /^\/drive\/v3\/files\/(?<id>[A-Za-z0-9_-]+)(?<c>\/copy)?$/u.exec(path) ??
    [];
  const file = files.find((each) => each.id === id);
  if (id === undefined || !["PATCH", "POST", "DELETE"].includes(method)) {
    return undefined;
  }
  if (file === undefined) {
    return notFound(`File ${id}`);
  }
  if (method === "DELETE") {
    files.splice(files.indexOf(file), 1);
    return { body: null, status: 204 };
  }
  if (copying !== undefined) {
    const copy: Stored = {
      ...file,
      createdTime: now(),
      id: newId("1Copy"),
      modifiedTime: now(),
      name: textOf(given.name) ?? `Copy of ${file.name}`,
    };
    files.push(copy);
    return ok(resource(copy));
  }
  if (method !== "PATCH") {
    return undefined;
  }
  const removed = new Set(
    (query.removeParents ?? "").split(",").filter((each) => each !== "")
  );
  const added = (query.addParents ?? "")
    .split(",")
    .filter((each) => each !== "");
  Object.assign(file, given, {
    modifiedTime: now(),
    parents: [
      ...(file.parents ?? ["root"]).filter((each) => !removed.has(each)),
      ...added,
    ],
  });
  return ok(resource(file));
};

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
const generated = (query: Readonly<Record<string, string>>) =>
  ok({
    ids: Array.from({ length: Number(query.count ?? 10) }, () => newId("1Gen")),
    kind: "drive#generatedIds",
    space: query.space ?? "drive",
  });

// Reading: a list, a file's fields, its text.
const read = (request: Request, files: readonly Stored[]): Answer => {
  const { path, query = {} } = request;
  if (path === "/drive/v3/files") {
    return list(files, query);
  }
  const changes = changesOf(request, files);
  if (changes !== undefined) {
    return changes;
  }
  const [, id, exporting] =
    /^\/drive\/v3\/files\/(?<id>[A-Za-z0-9_-]+)(?<e>\/export)?$/u.exec(path) ??
    [];
  if (id === undefined) {
    return others(request) ?? notFound(`GET ${path}`);
  }
  const file = [ROOT, ...files].find((each) => each.id === id);
  if (file === undefined) {
    return notFound(`File ${id}`);
  }
  if (exporting !== undefined) {
    return (EXPORTS[file.mimeType] ?? []).includes(query.mimeType ?? "")
      ? contentOf(request, file.content, query.mimeType ?? "")
      : error(
          403,
          "Export only supports Docs Editors files.",
          "fileNotExportable"
        );
  }
  if (query.alt === "media") {
    return file.mimeType.startsWith("application/vnd.google-apps.")
      ? error(
          403,
          "Only files with binary content can be downloaded. Use Export with Docs Editors files.",
          "fileNotDownloadable"
        )
      : contentOf(request, file.content, file.mimeType);
  }
  return ok(resource(file));
};

const fake: Fake = {
  answer: (request) => {
    const { account, method, path, query = {} } = request;
    const files = DRIVES[account] ?? [];
    if (method === "GET" && path === "/drive/v3/files/generateIds") {
      return generated(query);
    }
    if (method === "GET" && path === "/drive/v3/files/generateCseToken") {
      return error(
        403,
        "Client-side encryption is not turned on for this account.",
        "cseDisabled"
      );
    }
    const before = standing(files);
    const written = write(request, files);
    if (written !== undefined) {
      logChanges(account, before, files);
      return written;
    }
    return method === "GET"
      ? read(request, files)
      : (others(request) ?? notFound(`${method} ${path}`));
  },
  service: "google-drive",
};

export default fake;
