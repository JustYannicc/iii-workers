import { once } from "node:events";
import { createServer } from "node:http";
import { inspect } from "node:util";

import { Schema } from "effect";
import { expect, it } from "vitest";

import {
  boundAccessClient,
  AccessVerificationError,
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "../src/client.ts";
import { secret } from "../src/keys.ts";
import { respondReady } from "../src/testing.ts";

const token = { pool: "test", owner: secret(), generation: 1 };
const endpoint = async (
  status: number,
  body: string,
  type = "application/json"
) => {
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.url === "/internal/ready") {
      respondReady(req, res, token);
      return;
    }
    requests += 1;
    req.resume();
    res.writeHead(status, { "content-type": type });
    res.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || Schema.is(Schema.String)(address)) {
    throw new Error("Missing listener");
  }
  return {
    client: boundAccessClient(address.port, token),
    requests: () => requests,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};
const principal = {
  caller: "one",
  credential: "first",
  team: "team",
  expiresAt: Date.now() + 60_000,
  admin: false,
  maxConcurrent: 1,
  entitlements: [],
};

it.each([
  [401, "access_denied", "denied"],
  [403, "access_denied", "forbidden"],
  [429, "rate_limited", "rate_limited"],
  [401, "rate_limited", "unavailable"],
  [429, "access_denied", "unavailable"],
  [503, "access_denied", "unavailable"],
  [500, "outcome_unknown", "unavailable"],
  [404, "access_denied", "unavailable"],
] as const)("maps HTTP %i with %s to %s", async (status, error, reason) => {
  const listener = await endpoint(status, JSON.stringify({ error }));
  try {
    const key = secret();
    const calls = [
      listener.client.verify(key),
      listener.client.verifySession(key),
      listener.client.verifyTools(key),
      listener.client.consumeTools(key),
    ];
    const failures = await Promise.allSettled(calls);
    expect(listener.requests()).toBe(4);
    for (const failure of failures) {
      if (failure.status !== "rejected") {
        throw new Error("Unexpected verification");
      }
      const problem: unknown = failure.reason;
      expect(problem).toBeInstanceOf(AccessVerificationError);
      expect(problem).toMatchObject({ reason });
      expect(isAccessDenied(problem)).toBe(reason === "denied");
      expect(isAccessForbidden(problem)).toBe(reason === "forbidden");
      expect(isAccessRateLimited(problem)).toBe(reason === "rate_limited");
      expect(inspect(problem)).not.toContain(key);
    }
  } finally {
    listener.close();
  }
});

it("never treats malformed, oversized or unexpected replies as a denial or trusted principal", async () => {
  const marker = secret();
  const replies = [
    { status: 401, body: marker },
    {
      status: 401,
      body: JSON.stringify({ error: "access_denied", detail: marker }),
    },
    {
      status: 401,
      body: JSON.stringify({ error: "access_denied" }),
      type: "text/plain",
    },
    { status: 200, body: JSON.stringify({ ...principal, extra: marker }) },
    { status: 200, body: JSON.stringify({ ...principal, admin: true }) },
    { status: 200, body: JSON.stringify({ ...principal, expiresAt: 0 }) },
    { status: 200, body: JSON.stringify({ ...principal, team: "" }) },
    { status: 200, body: JSON.stringify(principal) + " ".repeat(16_384) },
  ];
  await Promise.all(
    replies.map(async ({ status, body, type }) => {
      const listener = await endpoint(status, body, type);
      try {
        const [result] = await Promise.allSettled([
          listener.client.verify(secret()),
        ]);
        if (result.status !== "rejected") {
          throw new Error("Invalid reply accepted");
        }
        const failure: unknown = result.reason;
        expect(failure).toBeInstanceOf(AccessVerificationError);
        expect(failure).toMatchObject({ reason: "unavailable" });
        expect(inspect(failure, { depth: 20 })).not.toContain(marker);
        expect(listener.requests()).toBe(1);
      } finally {
        listener.close();
      }
    })
  );
});

it("keeps transport and cancellation failures distinct from invalid credentials", async () => {
  const listener = await endpoint(200, JSON.stringify(principal));
  const { verify } = listener.client;
  const key = secret();
  try {
    await expect(verify("invalid")).rejects.toMatchObject({ reason: "denied" });
    const signal = AbortSignal.abort(new AccessVerificationError("denied"));
    await expect(verify(key, signal)).rejects.toMatchObject({
      reason: "unavailable",
    });
    expect(listener.requests()).toBe(0);
    await expect(verify(key)).resolves.toEqual(principal);
  } finally {
    listener.close();
  }
  await expect(verify(key)).rejects.toMatchObject({ reason: "unavailable" });
  expect(isAccessDenied({ reason: "denied" })).toBe(false);
});

it("never repeats an interrupted claim or falls back to read-only verification", async () => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === "/internal/ready") {
      respondReady(req, res, token);
      return;
    }
    paths.push(req.url ?? "");
    req.resume();
    res.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (address === null || Schema.is(Schema.String)(address)) {
      throw new Error("Missing listener");
    }
    await expect(
      boundAccessClient(address.port, token).consumeTools(secret())
    ).rejects.toMatchObject({ reason: "unavailable" });
    expect(paths).toEqual(["/internal/tools/consume"]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

const stamp = { directoryRevision: 0, directoryHistory: "a".repeat(64) };
const incomplete = [
  { directoryRevision: 0 },
  { directoryHistory: stamp.directoryHistory },
  ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "0", null, true].map(
    (directoryRevision) => ({
      ...stamp,
      directoryRevision,
    })
  ),
  ...[
    "",
    "a".repeat(65),
    `${stamp.directoryHistory}\n`,
    "a".repeat(63),
    "A".repeat(64),
    null,
    123,
  ].map((directoryHistory) => ({ ...stamp, directoryHistory })),
  { ...stamp, unexpected: true },
];

it.each(incomplete)(
  "rejects partial or malformed evidence on all routes (case %#)",
  async (fields) => {
    const service = await endpoint(
      200,
      JSON.stringify({ ...principal, ...fields })
    );
    try {
      const { verify, verifySession, verifyTools, consumeTools } =
        service.client;
      await Promise.all(
        [verify, verifySession, verifyTools, consumeTools].map(
          async (check) => {
            await expect(check(secret())).rejects.toMatchObject({
              reason: "unavailable",
            });
          }
        )
      );
      expect(service.requests()).toBe(4);
    } finally {
      service.close();
    }
  }
);

it.each([0, Number.MAX_SAFE_INTEGER])(
  "accepts paired evidence at revision %i except on sessions",
  async (directoryRevision) => {
    const reply = { ...principal, ...stamp, directoryRevision };
    const service = await endpoint(200, JSON.stringify(reply));
    try {
      const { verify, verifySession, verifyTools, consumeTools } =
        service.client;
      await Promise.all(
        [verify, verifyTools, consumeTools].map(async (check) => {
          await expect(check(secret())).resolves.toEqual(reply);
        })
      );
      await expect(verifySession(secret())).rejects.toMatchObject({
        reason: "unavailable",
      });
      expect(service.requests()).toBe(4);
    } finally {
      service.close();
    }
  }
);

it("accepts legacy verification without inventing either evidence field", async () => {
  const service = await endpoint(200, JSON.stringify(principal));
  try {
    const { verify, verifySession, verifyTools, consumeTools } = service.client;
    await Promise.all(
      [verify, verifySession, verifyTools, consumeTools].map(async (check) => {
        await expect(check(secret())).resolves.toStrictEqual(principal);
      })
    );
    expect(service.requests()).toBe(4);
  } finally {
    service.close();
  }
});

it.each([
  { team: "", expected: ["rejected", "fulfilled", "fulfilled"] },
  { admin: true, expected: ["rejected", "rejected", "rejected"] },
  { expiresAt: 0, expected: ["rejected", "rejected", "rejected"] },
  {
    entitlements: [
      {
        provider: "provider",
        organization: "org",
        workspace: "space",
        project: "project",
        product: "product",
        group: "group",
        expiresAt: principal.expiresAt,
      },
    ],
    expected: ["fulfilled", "rejected", "rejected"],
  },
])(
  "keeps purpose checks with or without directory evidence (case %#)",
  async ({ expected, ...fields }) => {
    await Promise.all(
      [{}, stamp].map(async (evidence) => {
        const reply = { ...principal, ...fields, ...evidence };
        const service = await endpoint(200, JSON.stringify(reply));
        try {
          const { verify, verifyTools, consumeTools } = service.client;
          const results = await Promise.allSettled(
            [verify, verifyTools, consumeTools].map(
              async (check) => await check(secret())
            )
          );
          expect(results.map((item) => item.status)).toEqual(expected);
          expect(service.requests()).toBe(3);
        } finally {
          service.close();
        }
      })
    );
  }
);

it("keeps rejected evidence private and never repeats a malformed claim", async () => {
  const service = await endpoint(
    200,
    JSON.stringify({ ...principal, directoryHistory: stamp.directoryHistory })
  );
  try {
    const [result] = await Promise.allSettled([
      service.client.consumeTools(secret()),
    ]);
    if (result.status !== "rejected") {
      throw new Error("Incomplete claim accepted");
    }
    const failure: unknown = result.reason;
    expect(failure).toBeInstanceOf(AccessVerificationError);
    expect(failure).toMatchObject({ reason: "unavailable" });
    expect(inspect(failure, { depth: 20 })).not.toContain(
      stamp.directoryHistory
    );
    expect(service.requests()).toBe(1);
  } finally {
    service.close();
  }
});
