// Whether the browser on one of connect's own pages is a person the operator named, and whether
// that can be trusted now. Both of connect's pages that act on a person's word use it: allowing a
// delivery (deliver-page.ts) and making a coding agent's key (agent-key-page.ts).
//
// `tailscale serve` sets the login header for the published page from the calling device and strips
// one a caller sent, which holds only while the http worker is reached through it alone
// (self-fetch.ts). A worker on the engine's own machine can still send the http worker any header.
import { Effect, Option } from "effect";

import { Operator } from "./operator.ts";
import { SelfFetch } from "./self-fetch.ts";

/** The Tailscale login of the person on the page, when it is one the operator allows. */
export const allowedLogin = Effect.fn("connect.allowedLogin")(
  function* allowedLogin(headers: Readonly<Record<string, string>>) {
    const { allowLogins } = yield* Operator;
    const login = (headers["tailscale-user-login"] ?? "").trim().toLowerCase();
    return login !== "" && allowLogins.includes(login)
      ? Option.some(login)
      : Option.none<string>();
  }
);

/** Why the login header proves nobody now, if it does not: the page refuses while this holds. */
export const loginUntrusted = SelfFetch.use((self) => self.check);
