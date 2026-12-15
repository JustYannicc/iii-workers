// What plex.tv answers for the account in these tests: the servers it reaches. Every other
// request goes to the server the worker chose, answered as each test says.
import type { Answer, ConnectFailure, Sent } from "connect/testing";

import { settings } from "../src/settings.ts";

export const MACHINE = "abc123machine";

/** A server as plex.tv lists it, without its token (connect withholds that). */
export interface Listed {
  readonly clientIdentifier: string;
  readonly name: string;
  readonly owned: boolean;
  readonly provides: string;
}

/** The person's own server. */
export const HOME: Listed = {
  clientIdentifier: MACHINE,
  name: "Home",
  owned: true,
  provides: "server",
};

/** A request for the servers the account reaches, which goes to plex.tv itself. */
export const isListing = (sent: Sent) =>
  sent.service === "plex-tv" &&
  sent.target === undefined &&
  sent.path === "/api/v2/resources";

/** plex.tv lists `servers`; everything else is answered by `answer`. */
export const reaching =
  (
    answer: (sent: Sent) => Answer | ConnectFailure,
    servers: readonly Listed[] = [HOME]
  ) =>
  (sent: Sent): Answer | ConnectFailure =>
    isListing(sent) ? { body: servers, status: 200 } : answer(sent);

/** The requests that went to a server, leaving out plex.tv's listing. */
export const onServer = (sent: readonly Sent[]) =>
  sent.filter(({ target }) => target !== undefined);

export const SETTINGS = {
  account: "",
  catch_up_hours: 24,
  poll_seconds: 0,
  server: "",
  users: [],
};

/** The worker's settings as the tests run it: the only server, following off. */
export const testSettings = settings.of(SETTINGS);
