// What the fake Confluence's v2 and v1 routes share: how they answer, and what they keep.
import type { Answer, Request } from "atlassian/stand-in";
import { Option, Schema } from "effect";

export type Kind = "pages" | "blogposts";

export interface StoredContent {
  readonly id: string;
  readonly kind: Kind;
  parentId: string | null;
  readonly spaceId: string;
  title: string;
  body: string;
  version: number;
  status: "archived" | "current" | "draft" | "trashed";
  readonly labels: string[];
  readonly attachments: {
    readonly id: string;
    /** Each version's name, type and bytes, the first version first. */
    readonly versions: {
      readonly title: string;
      readonly mediaType: string;
      readonly base64: string;
    }[];
  }[];
}

export const ok = (body: unknown, status = 200): Answer => ({ body, status });
export const refused = (status: number, message: string): Answer => ({
  body: { errors: [{ code: String(status), status, title: message }] },
  status,
});

export const decode = <A>(schema: Schema.Codec<A, unknown>, body: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(body));

/** A route: method, the path under the API's prefix, and what answers it. */
export type Route = readonly [
  string,
  RegExp,
  (request: Request, id: string) => Answer,
];
