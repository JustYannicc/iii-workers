// Access a provider's app holds apart: a suite of its own that signs in through another suite's OAuth
// app. Google ends an app's whole sign-in after some hours once it holds a Google Cloud permission,
// and has been seen to refuse health data to a token that carries anything else, so each of the two
// has a grant and a state of its own, and neither takes Gmail down with it. A person still presses
// once: connect asks for each in turn (sign-in.ts). Which suites these are is connect's to say, never
// a worker's, since a suite named here may use the other's app.

interface Apart {
  /** What people call it, for when none of its services is registered to say so. */
  readonly name: string;
  /** The suite whose OAuth apps it signs in through. */
  readonly with: string;
  /** Why the provider is asked for it on a page of its own, in one line for the person. */
  readonly because: string;
  /** It signs in through the app's client for agents, where that suite's apps have one. */
  readonly client?: "agents";
  /** How that client is made at the provider, for the app's form. */
  readonly clientHow?: string;
  /** Its one service, where that is connect's own and no worker's (own-services.ts). */
  readonly own?: {
    readonly id: string;
    /** What it is for, and why the page does not tick it by itself, as a description says it. */
    readonly about: string;
    readonly unticked_because: string;
    /** What its account's row says once it has ended. */
    readonly ended: string;
    /** What the provider needs to say who signed in, and no more. */
    readonly identityScopes: readonly string[];
    /**
     * The products whose tools it covers, one line each: the service, which is also the name of the
     * one worker that may describe it; the whole address of the product's tools, the only place its
     * token goes to besides `identity`; and what the provider lists for them, the only permissions
     * ever asked for. A new product is a line here, and a decision.
     */
    readonly tools: readonly {
      readonly service: string;
      readonly url: string;
      readonly scopes: readonly string[];
    }[];
    /**
     * How the provider signs people in, and where it says who did: the only addresses besides the
     * tools that a code, a secret or a token of it goes to. Written here, never read from a service
     * it covers: any worker can describe one.
     */
    readonly signsIn: {
      readonly authorization_endpoint: string;
      readonly authorization_params: Readonly<Record<string, string>>;
      readonly issuer: string;
      readonly token_endpoint: string;
    };
    readonly identity: {
      readonly id: string;
      readonly name: string;
      readonly url: string;
    };
  };
}

const APART: ReadonlyMap<string, Apart> = new Map([
  [
    "google-cloud",
    {
      because:
        "Google may want it signed in again every day. Gmail and the rest stay on.",
      name: "Google Cloud",
      with: "google",
    },
  ],
  [
    "google-health",
    {
      because: "Google wants health data asked for alone.",
      name: "Google Health",
      with: "google",
    },
  ],
  [
    // Google takes a call to its own tools only from a client marked for agents, which may not be
    // one a person's own sign-in uses.
    "google-agents",
    {
      because: "Google asks once more, for agents.",
      client: "agents",
      clientHow:
        "Google's own tools take only a client marked for agents. Make a second one in the same project: Web application, the same redirect address, and tick Use this client for an AI-powered agent.",
      name: "Google's tools for agents",
      own: {
        about:
          "From February 2027 Google wants AI agents to use its own tools. It asks for this on a page of its own",
        ended:
          "Agents need a new sign-in at Google. Gmail and the rest still work.",
        id: "google-agent-tools",
        identity: {
          id: "sub",
          name: "email",
          url: "https://openidconnect.googleapis.com/v1/userinfo",
        },
        identityScopes: [
          "openid",
          "https://www.googleapis.com/auth/userinfo.email",
        ],
        signsIn: {
          authorization_endpoint:
            "https://accounts.google.com/o/oauth2/v2/auth",
          authorization_params: {
            access_type: "offline",
            // This grant holds what it was asked for and nothing the person gave the app before.
            include_granted_scopes: "false",
            prompt: "select_account consent",
          },
          issuer: "https://accounts.google.com",
          token_endpoint: "https://oauth2.googleapis.com/token",
        },
        // https://developers.google.com/workspace/guides/configure-mcp-servers
        tools: [
          {
            scopes: [
              "https://www.googleapis.com/auth/gmail.compose",
              "https://www.googleapis.com/auth/gmail.readonly",
            ],
            service: "gmail",
            url: "https://gmailmcp.googleapis.com/mcp/v1",
          },
          {
            scopes: [
              "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
              "https://www.googleapis.com/auth/calendar.events.readonly",
            ],
            service: "google-calendar",
            url: "https://calendarmcp.googleapis.com/mcp/v1",
          },
          {
            scopes: ["https://www.googleapis.com/auth/documents.readonly"],
            service: "google-docs",
            url: "https://docsmcp.googleapis.com/mcp/v1",
          },
          {
            scopes: ["https://www.googleapis.com/auth/drive.readonly"],
            service: "google-drive",
            url: "https://drivemcp.googleapis.com/mcp/v1",
          },
          {
            scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
            service: "google-sheets",
            url: "https://sheetsmcp.googleapis.com/mcp/v1",
          },
          {
            scopes: ["https://www.googleapis.com/auth/presentations.readonly"],
            service: "google-slides",
            url: "https://slidesmcp.googleapis.com/mcp/v1",
          },
        ],
        unticked_because: "Agents don't need it yet",
      },
      with: "google",
    },
  ],
]);

/** Connect's own services: what each is, its suite, and the suite whose services it covers. */
export const OWN = [...APART].flatMap(([id, { name, own, with: app }]) => {
  if (own === undefined) {
    return [];
  }
  const { ended: _said, ...described } = own;
  return [{ ...described, name, suite: { id, name }, with: app }];
});

/** How a suite is kept apart, if it is. */
export const apartOf = (suite: string): Apart | undefined => APART.get(suite);

/** The suite whose OAuth apps a suite signs in through: its own, but for one kept apart. */
export const appSuite = (suite: string): string =>
  APART.get(suite)?.with ?? suite;

/** Whether a suite signs in through the client for agents of another suite's app. */
export const isForAgents = (suite: string): boolean =>
  APART.get(suite)?.client === "agents";

/** The suite that signs in through a suite's clients for agents, if there is one. */
export const agentsSuiteOf = (suite: string): string | undefined =>
  [...APART].find(
    ([, each]) => each.with === suite && each.client === "agents"
  )?.[0];

/** How the client for agents of a suite's app is made; nothing where its apps have none. */
export const agentsClientHow = (suite: string): string | undefined =>
  APART.get(agentsSuiteOf(suite) ?? "")?.clientHow;

/** Whether another suite signs in through this one's OAuth apps, or this one through another's. */
export const sharesApp = (suite: string): boolean =>
  APART.has(suite) || [...APART.values()].some((each) => each.with === suite);
