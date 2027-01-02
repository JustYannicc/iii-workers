/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// How a service worker describes its website. The description is the boundary: a run may visit
// only the pages and call only the JSON endpoints listed here, on the origins listed here.
import { Schema } from "effect";

export const SiteId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u)
).annotate({ description: "The site's id, usually the service worker's name" });

const ORIGIN =
  /^(?:https:\/\/[a-z0-9.-]+(?::\d+)?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)$/u;
export const isOrigin = (text: string) => ORIGIN.test(text);
const Origin = Schema.String.check(Schema.isPattern(ORIGIN)).annotate({
  description:
    "An https origin with no path, or http on localhost for a stand-in",
});

const Glob = Schema.String.check(Schema.isPattern(/^\/[^\s#?]*$/u)).annotate({
  description:
    "A path pattern: * is one segment, ** at the end is anything below. Query strings are allowed on any matching path",
});

const Css = Schema.NonEmptyString;

export const Endpoint = Schema.Struct({
  method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  origin: Schema.optionalKey(
    Origin.annotate({
      description:
        "Where the endpoint lives when it is not the site's first origin, such as an API host the pages call; must be listed in origins or apis",
    })
  ),
  path: Glob,
  headers: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The headers a caller may set on this endpoint, in lower case, such as a visitor's token its pages send; none when left out. Never cookie, authorization, a method override, or a header the description derives",
    })
  ),
});

const HeaderName = Schema.String.check(
  Schema.isPattern(/^(?!cookie$)[a-z][a-z0-9-]{0,63}$/u)
).annotate({ description: "A header name in lower case; never cookie" });

/** Where the one-use code comes from that a token endpoint takes. */
const CodeFrom = Schema.Struct({
  back: Glob.annotate({
    description:
      "The page of the token's origin the sign-in host sends the frame back to, with `code` and `state` in its query",
  }),
  field: Schema.NonEmptyString.annotate({
    description:
      "Where the address on the sign-in host is in the answer's JSON, dotted",
  }),
  path: Schema.String.check(Schema.isPattern(/^\/[^\s#]*$/u)).annotate({
    description:
      "What the pages GET on the token's origin for that address; it must be one of the site's endpoints",
  }),
  provider: Origin.annotate({
    description:
      "The sign-in host the address must be on; one of the site's origins or apis",
  }),
}).annotate({
  description:
    "For a token traded for a one-use code, as a site does that signs its app in silently (OpenID Connect with prompt=none): the page asks for an address, opens it in a hidden frame, and adds the code and state it comes back with to the token endpoint's query. Needs transport page and a token fetched with GET",
});
export type CodeFrom = typeof CodeFrom.Type;

/**
 * A credential the site's own pages derive from the session and send to its API. web-sessions
 * derives it at each call and adds it; nobody who calls sees it.
 */
export const Auth = Schema.Union([
  Schema.Struct({
    cookie: Schema.NonEmptyString.annotate({
      description: "The cookie whose value is sent",
    }),
    header: HeaderName,
    prefix: Schema.optionalKey(Schema.String),
  }).annotate({
    description:
      "A header from a cookie, such as Twitch's Authorization: OAuth <auth-token>",
  }),
  Schema.Struct({
    area: Schema.optionalKey(
      Schema.Literals(["local", "session"]).annotate({
        description:
          "localStorage (default) or sessionStorage, where an app such as an OIDC client keeps its token",
      })
    ),
    field: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "A dotted path into the stored value when it holds JSON, such as session.token. * stands for a key that is another for each account, where there is only that one; with none or several there is no value, and the header is left out",
      })
    ),
    header: HeaderName,
    origin: Origin.annotate({ description: "Whose storage holds it" }),
    prefix: Schema.optionalKey(Schema.String),
    storage: Schema.NonEmptyString.annotate({
      description: "The key in that storage",
    }),
  }).annotate({
    description:
      "A header from the page's storage, such as a bearer token a web app keeps",
  }),
  Schema.Struct({
    header: Schema.optionalKey(HeaderName),
    in_body: Schema.optionalKey(
      Schema.String.check(
        Schema.isPattern(
          /^[A-Za-z][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z][A-Za-z0-9_-]{0,63}){0,7}$/u
        )
      ).annotate({
        description:
          "In place of header: the field of a call's JSON body the pages send the token in, dotted, such as variables.accessToken of a GraphQL call. Every call to this API then needs an object as its body, and one that sets the field itself is refused",
      })
    ),
    only: Schema.optionalKey(
      Schema.Literals(["account", "visitor"]).annotate({
        description:
          "Whose calls carry it, for a site whose pages send one token for a customer and another for a visitor; everybody's when left out",
      })
    ),
    prefix: Schema.optionalKey(Schema.String),
    token: Schema.Struct({
      body: Schema.optionalKey(Schema.Json),
      code_from: Schema.optionalKey(CodeFrom),
      field: Schema.optionalKey(
        Schema.NonEmptyString.annotate({
          description:
            "Where the token is in the JSON answer, dotted; access_token when left out",
        })
      ),
      from_header: Schema.optionalKey(
        HeaderName.annotate({
          description:
            "Take the token from this response header instead of the body",
        })
      ),
      method: Schema.Literals(["GET", "POST"]),
      origin: Schema.optionalKey(Origin),
      path: Schema.String.check(Schema.isPattern(/^\/[^\s#]*$/u)),
      signed_out_status: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 599, minimum: 200 })
        ).annotate({
          description:
            "The status that says nobody is signed in when it comes without a token, for an endpoint that does not answer 401 then, such as 204 from one with nothing to give. Nothing else then says so: a 401 or a redirect, from it or from the API, is the site's trouble. Left out, a 401 or a redirect to sign in says it, and any other answer without a token is the site's trouble",
        })
      ),
      ttl_s: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 86_400, minimum: 10 })
        ).annotate({
          description:
            "How long the token lasts when it does not say itself (a JWT says); 300 when left out",
        })
      ),
    }).annotate({
      description:
        "The endpoint the site's pages call for the token; it must be one of the site's endpoints",
    }),
  }).annotate({
    description:
      "A header, or a field of the JSON body, from a token the pages fetch and keep in memory, such as an access token from an OAuth refresh or a visitor token from a response header; web-sessions fetches it the same way and keeps it only in memory. It names exactly one of header and in_body",
  }),
  Schema.Struct({
    scheme: Schema.Literal("sapisidhash"),
  }).annotate({
    description:
      "Google's SAPISIDHASH, from the SAPISID cookie and the site's first origin, as YouTube's pages send it",
  }),
]);
export type Auth = typeof Auth.Type;

export const Api = Schema.Struct({
  auth: Schema.optionalKey(Schema.Array(Auth)),
  cookie_path: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A safe GET path on this API origin where the browser can read its cookies after sign-in and checks. No query, fragment or wildcard.",
    })
  ),
  login_field: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "For a cookie_path that answers JSON: the true or false field saying whether the browser holds a login there. Read right after a sign-in, so an account that cannot renew says so then",
    })
  ),
  headers: Schema.optionalKey(
    // Any name decodes, so registration refuses a wrong one rather than dropping it unseen.
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "Fixed headers the pages send, such as a client name and version, in lower case. Never cookie, authorization or a method override: credentials are auth",
    })
  ),
  origin: Origin,
});
export type Api = typeof Api.Type;

/**
 * The version of the site description and of the calls on it. Raised with every change a service
 * worker must follow; web-sessions refuses a description written for another one. 2 added
 * `require_egress`, which is now accepted and ignored: where traffic leaves is the person's setting.
 * 3 added `sign_in_at`, and `origin` on a run, so a web-sessions that would ignore both refuses
 * the description instead of running on the wrong origin. 4 adds cookie_path and signed_out. 5 adds
 * `code_from` and `only` on a token: one that ignored them would send the wrong token, or none. 6
 * adds `in_body` and `signed_out_status` on a token: one that ignored them would send no token, or
 * never ask the person to sign in. 7 adds declared fragments and the step that opens one.
 * 8 adds fixed button words per function. An older worker must refuse the description.
 */
export const CONTRACT = 8;

/** Older descriptions are accepted without the fields added after their version. */
export const CONTRACTS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, CONTRACT];

/** The oldest worker that understands every field the site relies on. */
export const leastContract = (site: Site) => {
  if (site.acts !== undefined) {
    return 8;
  }
  if (site.fragments !== undefined) {
    return 7;
  }
  const tokens = (site.apis ?? [])
    .flatMap((api) => api.auth ?? [])
    .filter((auth) => "token" in auth);
  if (
    tokens.some(
      ({ in_body, token }) =>
        in_body !== undefined || token.signed_out_status !== undefined
    )
  ) {
    return 6;
  }
  if (
    tokens.some(
      ({ only, token }) => only !== undefined || token.code_from !== undefined
    )
  ) {
    return 5;
  }
  if (
    (site.apis ?? []).some((api) => api.cookie_path !== undefined) ||
    ("endpoint" in site.signed_in && site.signed_in.signed_out !== undefined)
  ) {
    return 4;
  }
  if (site.sign_in_at !== undefined) {
    return 3;
  }
  return site.require_egress === undefined ? 1 : 2;
};

// A call can name its origin even when nothing in the description requires contract 3.
// An older worker would silently run it on the first origin.
export const registrationContract = (site: Site) =>
  Math.max(3, leastContract(site));

export const Site = Schema.Struct({
  acts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Array(Schema.String)).annotate({
      description:
        "For a single approved click with no recipient or published content, the exact button spellings by function id of the site's owner",
    })
  ),
  apis: Schema.optionalKey(
    Schema.Array(Api).annotate({
      description:
        "Where the site's JSON API lives and what its pages send with each call. Only cookie_path permits a visit to collect cookies on an API-only origin.",
    })
  ),
  contract: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "The web-sessions contract the description is written for; the kit's defineSite fills it in",
    })
  ),
  endpoints: Schema.Array(Endpoint).annotate({
    description:
      "The JSON endpoints the site's own pages call, and nothing else: a run may call only these",
  }),
  id: SiteId,
  name: Schema.NonEmptyString,
  origins: Schema.Array(Origin).check(Schema.isMinLength(1)).annotate({
    description:
      "Where the site lives. Paths go to the first, or to the one a call names in origin; cookies and storage are saved for each",
  }),
  pace_ms: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ maximum: 60_000, minimum: 250 })
    ).annotate({
      description:
        "The least time between two page loads or JSON calls for one account; the worker's pace setting when left out. Never below the setting",
    })
  ),
  require_egress: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "Accepted and ignored: a site does not choose where its accounts leave. The person puts a site, or one account of it, on an egress route in web-sessions' routes setting; by default everything leaves from the engine",
    })
  ),
  pages: Schema.Array(Glob).annotate({
    description: "The paths a run may go to",
  }),
  fragments: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The views a fragment step may open on a declared page, without #. As for pages, * matches one segment and a final ** anything below. None unless listed",
    })
  ),
  sign_in_at: Schema.optionalKey(
    // Any text here, so that registering refuses one that is no origin by its name: a record that
    // takes only origins would leave the others out.
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "For a site whose origins each sign in on a sign-in provider of their own (one store per country): by origin, the origin that signs it in, both from origins and written the same way, with no path and no slash at the end. A call's sign-in page is its origin's provider's, and it runs only on an origin its session was signed in on. Left out, every origin shares one sign-in",
    })
  ),
  sign_in: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(
        Schema.Struct({ css: Css, submit: Schema.optionalKey(Css) }).annotate({
          description: "Where a one-time code goes, when the site asks for one",
        })
      ),
      next: Schema.optionalKey(
        Css.annotate({
          description:
            "For a form that asks for the user first and the password on the next screen: what continues after the user",
        })
      ),
      password: Css,
      path: Glob,
      submit: Css,
      username: Css,
    }).annotate({
      description:
        "The site's sign-in form, for signing in from the vault where the person allowed it; also the page a person finishes signing in on",
    })
  ),
  ends_by_hand: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The person has more to do in the tab once they are signed in, such as choosing a profile: web-sessions never ends the sign-in by itself, and waits for their button or for the tab to be closed",
    })
  ),
  // No contract bump: a web-sessions that ignores it asks the person at once, as before.
  signed_out_may_pass: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The site sometimes says for a while that an account is signed out though it is not. web-sessions then opens the saved session again a few times over the next hours and looks, without typing or pressing anything; a yes connects the account again",
    })
  ),
  // No contract bump: a web-sessions that ignores it says that it cannot tell.
  signed_in_as: Schema.optionalKey(
    Schema.Struct({
      attr: Schema.optionalKey(Schema.String),
      css: Css,
    }).annotate({
      description:
        "Where the page the signed_in check ends on says whose account it is, such as the name in its account menu. The person sees it before a sign-in from their own browser counts; without it they are told that iii cannot tell",
    })
  ),
  // No contract bump: a web-sessions that ignores it opens the site's home, as before.
  sign_in_start: Schema.optionalKey(
    Schema.Struct({
      click: Schema.optionalKey(
        Css.annotate({
          description:
            "What to click on that page to get to the sign-in form, for a site whose form has no address of its own",
        })
      ),
      path: Glob,
    }).annotate({
      description:
        "Where a person's sign-in starts, for a site whose form is not in sign_in: the page to open. Without either, the tab opens the site's home and the person looks for the sign-in there",
    })
  ),
  signed_in: Schema.Union([
    Schema.Struct({
      css: Css,
      path: Glob,
      // No contract bump: a web-sessions that ignores it only keeps more sign-ins to check again.
      signed_out: Schema.optionalKey(
        Css.annotate({
          description:
            "An element the site shows only to a visitor. When a person's sign-in is checked and it shows, they are signed out; without it or a sign-in form, the sign-in is kept as not confirmed.",
        })
      ),
    }).annotate({
      description: "Signed in when this element appears on this page",
    }),
    Schema.Struct({
      endpoint: Glob,
      signed_out: Schema.optionalKey(
        Css.annotate({
          description:
            "A visible login choice on a declared host during an API check. A second visit must confirm the match before the account is signed out.",
        })
      ),
      // No contract bump: a web-sessions that ignores it renews after a refusal only, as before.
      renew_before_end_minutes: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 1440, minimum: 1 })
        ).annotate({
          description:
            "For an app whose login at its provider ends together with its token, so that a renewal after the refusal comes too late: how long before the token's own end a check lets the app fetch a new one. The hourly job then checks the account in that time too. Needs signed_out and a header kept in the app's storage. When no new token comes, the session stays as it was",
        })
      ),
      redirects: Schema.optionalKey(
        Schema.Struct({
          login: Schema.Array(Glob),
          consent: Schema.Array(Glob),
          challenge: Schema.Array(Glob),
        }).annotate({
          description:
            "Same-site path prefixes that explain where a sign-in check redirected the person.",
        })
      ),
    }).annotate({
      description:
        "A GET must answer 2xx when known. With redirects or an exact entry in pages, the loaded document must be on this path without a sign-in or security check",
    }),
  ]),
  transport: Schema.optionalKey(
    Schema.Literals(["http", "page"]).annotate({
      description:
        "How web-sessions::json calls the site: http (default) sends the session's cookies without a page; page calls fetch inside a signed-in tab, for a site that checks the client. An API host in apis is then called from the site's own page, as its pages call it",
    })
  ),
  trouble: Schema.optionalKey(
    Schema.Struct({
      captcha: Schema.optionalKey(Schema.Array(Css)),
      confirm_identity: Schema.optionalKey(Schema.Array(Css)),
      payment_confirmation: Schema.optionalKey(
        Schema.Array(Css).annotate({
          description:
            "Elements that mean a payment waits for the person (3-D Secure, an app confirmation): the run stops with NeedsPerson payment_confirmation and the account stays connected",
        })
      ),
      second_factor: Schema.optionalKey(Schema.Array(Css)),
    }).annotate({
      description:
        "Elements that mean the person is needed, beyond the common ones web-sessions knows (reCAPTCHA, hCaptcha, Turnstile, one-time-code fields)",
    })
  ),
});
export type Site = typeof Site.Type;
