// What the Drive fake's routes share: Drive's error shape, a small router, and a made-up user.
import type { Answer, Sent } from "signalbox-connect/testing";

export type Request = Sent & { readonly account: string };

export const error = (
  status: number,
  message: string,
  reason: string
): Answer => ({
  body: { error: { code: status, errors: [{ message, reason }], message } },
  status,
});

export const ok = (body: unknown): Answer => ({ body, status: 200 });

export const notFound = (what: string) =>
  error(404, `${what} not found.`, "notFound");

export interface Route {
  readonly method: Sent["method"];
  readonly pattern: RegExp;
  readonly answer: (request: Request, parts: readonly string[]) => Answer;
}

/** The first route whose method and path match; undefined for none. */
export const routed = (
  routes: readonly Route[],
  request: Request
): Answer | undefined => {
  for (const each of routes) {
    const match = each.pattern.exec(request.path);
    if (each.method === request.method && match !== null) {
      return each.answer(request, match.slice(1));
    }
  }
  return undefined;
};

export const NOW = "2026-12-08T09:00:00.000Z";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/User
export const userOf = (account: string) => ({
  displayName: `The ${account} account`,
  emailAddress: `${account}@example.com`,
  kind: "drive#user",
  me: true,
  permissionId: `perm-${account}`,
});

/** The request's JSON body as a record, or an empty one. */
export const bodyOf = (request: Request): Record<string, unknown> =>
  typeof request.body === "object" && request.body !== null
    ? { ...request.body }
    : {};
