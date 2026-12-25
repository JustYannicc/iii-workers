// The fake Confluence's v1 routes under /wiki/rest/api, as far as the tests use them: CQL search,
// labels added to a page, pages archived, and attachments uploaded as multipart form parts (the
// file, minorEdit and the comment), which Confluence takes only with X-Atlassian-Token: no-check.
import type { Answer, Request } from "atlassian/stand-in";
import { Schema } from "effect";

import { decode, ok, refused } from "./fake-answers.ts";
import type { Route, StoredContent } from "./fake-answers.ts";

const AT = "2026-12-08T10:00:00.000Z";

const Labels = Schema.Array(
  Schema.Struct({ name: Schema.String, prefix: Schema.String })
);
const Archive = Schema.Struct({
  pages: Schema.Array(Schema.Struct({ id: Schema.Finite })),
});
// The bytes connect sends for an upload, once it carries them.
const Upload = Schema.Struct({
  body_base64: Schema.String,
  content_type: Schema.String,
});

/** The parts of a multipart/form-data body: its text fields, and its files. */
const partsOf = (request: Request) => {
  const upload = decode(Upload, request);
  const boundary =
    upload === undefined
      ? undefined
      : /boundary=(?<b>[^;]+)/u.exec(upload.content_type)?.groups?.b;
  const fields = new Map<string, string>();
  const files: { name: string; type: string; base64: string }[] = [];
  if (upload === undefined || boundary === undefined) {
    return { fields, files };
  }
  const text = Buffer.from(upload.body_base64, "base64").toString("latin1");
  for (const part of text.split(`--${boundary}`)) {
    const split = part.indexOf("\r\n\r\n");
    const head = part.slice(0, split);
    const field = /name="(?<n>[^"]*)"/u.exec(head)?.groups?.n;
    if (split === -1 || field === undefined) {
      continue;
    }
    const value = part.slice(split + 4).replace(/\r\n$/u, "");
    const filename = /filename="(?<f>[^"]*)"/u.exec(head)?.groups?.f;
    if (filename === undefined) {
      fields.set(field, value);
    } else {
      files.push({
        base64: Buffer.from(value, "latin1").toString("base64"),
        name: filename,
        type:
          /Content-Type: (?<t>[^\r]+)/u.exec(head)?.groups?.t ??
          "application/octet-stream",
      });
    }
  }
  return { fields, files };
};

export const v1Routes = (fake: {
  readonly headers: Readonly<Record<string, string>>;
  readonly pages: Map<string, StoredContent>;
  readonly live: () => readonly StoredContent[];
  readonly nextId: () => string;
}): Route[] => {
  // CQL as far as the tests use it: a word in a title (text ~ "word"), else all.
  const search = ({ query }: Request): Answer => {
    const word = /~\s*"(?<word>[^"]+)"/u
      .exec(query?.cql ?? "")
      ?.groups?.word?.toLowerCase();
    const found = fake
      .live()
      .filter(
        (page) => word === undefined || page.title.toLowerCase().includes(word)
      )
      .map((page) => ({
        content: {
          id: page.id,
          status: "current",
          title: page.title,
          type: "page",
        },
        excerpt: "Ship @@@hl@@@&amp;@@@endhl@@@ tell.",
        lastModified: AT,
        resultGlobalContainer: {
          displayUrl: "/spaces/ENG",
          title: "Engineering",
        },
        title: `@@@hl@@@${page.title}@@@endhl@@@`,
        url: `/spaces/ENG/pages/${page.id}`,
      }));
    // v1 reads a cursor only with next=true, as its next link carries.
    const start = query?.next === "true" ? Number(query.cursor ?? "0") : 0;
    const size = Number(query?.limit ?? "25");
    const more = start + size < found.length;
    return ok({
      _links: more
        ? {
            next: `/rest/api/search?cql=x&next=true&cursor=${start + size}&limit=${size}&start=${start + size}`,
          }
        : {},
      results: found.slice(start, start + size),
      size: Math.min(size, found.length - start),
    });
  };

  // An upload: POST adds files, PUT also makes a file of the same name its next version.
  const upload =
    (replace: boolean) =>
    (request: Request, id: string): Answer => {
      if (fake.headers["X-Atlassian-Token"] !== "no-check") {
        return refused(403, "XSRF check failed");
      }
      const page = fake.pages.get(id);
      const parts = partsOf(request);
      if (page === undefined) {
        return refused(404, "Content not found.");
      }
      if (parts.files.length === 0) {
        return refused(400, "No file in the request.");
      }
      if (!parts.fields.has("minorEdit")) {
        return refused(400, "minorEdit is required.");
      }
      const results = parts.files.map((file) => {
        const version = {
          base64: file.base64,
          mediaType: file.type,
          title: file.name,
        };
        const same = page.attachments.find(
          (each) => each.versions.at(-1)?.title === file.name
        );
        if (same !== undefined && replace) {
          same.versions.push(version);
          return same;
        }
        const added = { id: `att${fake.nextId()}`, versions: [version] };
        page.attachments.push(added);
        return added;
      });
      return ok({
        results: results.map((each) => ({
          _links: { webui: `/spaces/ENG/pages/${id}?preview=${each.id}` },
          id: each.id,
          status: "current",
          title: each.versions.at(-1)?.title,
          type: "attachment",
          version: { number: each.versions.length },
        })),
        size: results.length,
      });
    };

  return [
    [
      "GET",
      /^\/user$/u,
      ({ query }) =>
        ok({ accountId: query?.accountId, displayName: "Ada Example" }),
    ],
    ["GET", /^\/search$/u, search],
    // A macro's body, converted: as Confluence answers it, with a mediaToken for its files.
    [
      "GET",
      /^\/content\/(?<id>\d+)\/history\/1\/macro\/id\/m-1\/convert\/view$/u,
      (_request, id) =>
        ok({
          mediaToken: {
            collectionIds: [`contentId-${id}`],
            contentId: id,
            expiryDateTime: AT,
            fileIds: [],
            token: "media-token-1",
          },
          representation: "view",
          value: "<p>Ship &amp; tell.</p>",
        }),
    ],
    [
      "POST",
      /^\/content\/(?<id>\d+)\/label$/u,
      ({ body }, id) => {
        const page = fake.pages.get(id);
        const labels = decode(Labels, body);
        if (page === undefined || labels === undefined) {
          return refused(page === undefined ? 404 : 400, "Invalid labels.");
        }
        for (const label of labels) {
          if (!page.labels.includes(label.name)) {
            page.labels.push(label.name);
          }
        }
        return ok({
          results: page.labels.map((name) => ({ name, prefix: "global" })),
          size: page.labels.length,
        });
      },
    ],
    [
      "POST",
      /^\/content\/archive$/u,
      ({ body }) => {
        const ask = decode(Archive, body);
        if (ask === undefined) {
          return refused(400, "Invalid archive request.");
        }
        for (const { id } of ask.pages) {
          const page = fake.pages.get(String(id));
          if (page !== undefined) {
            page.status = "archived";
          }
        }
        return ok({ id: "task-1", links: { status: "/rest/api/longtask/1" } });
      },
    ],
    ["POST", /^\/content\/(?<id>\d+)\/child\/attachment$/u, upload(false)],
    ["PUT", /^\/content\/(?<id>\d+)\/child\/attachment$/u, upload(true)],
    [
      "GET",
      /^\/content\/(?<id>\d+)\/child\/attachment\/att\d+\/download$/u,
      (request, id) => {
        const found = fake.pages
          .get(id)
          ?.attachments.find((each) =>
            request.path.endsWith(`/${each.id}/download`)
          );
        const version =
          found?.versions[
            Number(request.query?.version ?? found.versions.length) - 1
          ];
        // Atlassian answers the bytes from its media store; connect follows the redirect.
        return version === undefined
          ? refused(404, "Attachment not found.")
          : {
              body: version.base64,
              content_type: version.mediaType,
              status: 200,
            };
      },
    ],
  ];
};
