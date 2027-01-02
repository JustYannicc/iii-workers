import { createHash, randomUUID } from "node:crypto";

import { Clock, Effect, Option, Schema } from "effect";
import {
  call,
  callerName,
  CurrentInvocation,
  EvlogLogger,
  implement,
} from "iii-effect";

import { services } from "./accounts.ts";
import { mcpServersList } from "./callees.ts";
import { mcpServersDismiss, mcpServersPropose } from "./contracts.ts";
import { hrefOf, refusal, serverAddress } from "./mcp-server-address.ts";
import {
  onePress,
  tellConnections,
  updateRegistry,
} from "./mcp-server-records.ts";
import type { Registry } from "./mcp-server-records.ts";

type Proposal = Registry["open"][number];
type Listed = typeof mcpServersList.output.Type;
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const proposalId = (address: string, nonce: string) =>
  `${nonce}.${digest(address + nonce)}`;
const sessionOf = Schema.decodeUnknownOption(
  Schema.Struct({
    __harness_session: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  })
);

// Keep the quota key separate from the attribution shown on the page.
const proposer = Effect.gen(function* proposer() {
  const caller = yield* callerName;
  const stamp = sessionOf((yield* CurrentInvocation)?.metadata);
  const chat =
    caller === "harness" && Option.isSome(stamp)
      ? stamp.value.__harness_session
      : undefined;
  const agent = digest(JSON.stringify([caller, chat]));
  if (caller === undefined || caller === "harness" || caller === "mcp-server") {
    return { agent };
  }
  return { agent, by: caller };
});
const month = 30 * 24 * 60 * 60 * 1000;

export const takenAddresses = (view: Listed) =>
  new Set(
    view.servers.flatMap(({ target, transport }) => {
      const address = transport === "http" ? hrefOf(target) : undefined;
      return address === undefined ? [] : [address];
    })
  );

export const checkService = Effect.fn("connect.checkMcpService")(
  function* checkService(host: string) {
    const registered = yield* services.list;
    for (const { id, auth } of registered) {
      if (
        auth.type === "mcp_client" &&
        URL.parse(auth.url)?.hostname.replace(/\.$/u, "") === host
      ) {
        return yield* refusal("known_service", id);
      }
    }
    return registered;
  }
);

export const proposalFrom = (book: Registry, id: string) => {
  const item = book.open.find((candidate) => candidate.id === id);
  const [nonce] = id.split(".");
  return item && nonce !== undefined && proposalId(item.address, nonce) === id
    ? item
    : undefined;
};

export const retire = (taken: ReadonlySet<string>) =>
  updateRegistry((book) => {
    const open = book.open.filter(({ address }) => !taken.has(address));
    return open.length === book.open.length ? book : { ...book, open };
  });

const declined = (
  book: Registry,
  item: Proposal,
  taken: Set<string>,
  now: number
) => {
  const { address, agent } = item;
  if (
    taken.has(address) ||
    Object.values(book.names).some(({ active }) => active?.address === address)
  ) {
    return "already_there" as const;
  }
  if ((book.dismissed[digest(address)] ?? 0) > now) {
    return "dismissed" as const;
  }
  if (book.open.some((other) => other.address === address)) {
    return "already_proposed" as const;
  }
  return book.open.length >= 10 ||
    book.open.filter((other) => other.agent === agent).length >= 3
    ? ("too_many" as const)
    : undefined;
};

export const mcpServersProposeLive = implement(mcpServersPropose, (input) =>
  Effect.gen(function* propose() {
    const { address, host } = yield* serverAddress(input.address, true);
    yield* checkService(host);
    const author = yield* proposer;
    const now = yield* Clock.currentTimeMillis;
    const id = proposalId(address, randomUUID());
    const item = {
      ...input,
      address,
      host,
      id,
      ...author,
      proposed_at: new Date(now).toISOString(),
    };
    // This reads local inventory only. No DNS, validation, configuration or guard call.
    const taken = yield* call(mcpServersList, {}).pipe(
      Effect.map(takenAddresses),
      Effect.orElseSucceed(() => new Set<string>())
    );
    const { after } = yield* updateRegistry((book) => {
      const open = book.open.filter((p) => !taken.has(p.address));
      const current =
        open.length === book.open.length ? book : { ...book, open };
      if (declined(current, item, taken, now)) {
        return current;
      }
      const dismissed = Object.fromEntries(
        Object.entries(book.dismissed).filter(([, until]) => until > now)
      );
      return { ...book, dismissed, open: [...open, item] };
    });
    const because = proposalFrom(after, id)
      ? undefined
      : declined(after, item, taken, now);
    (yield* EvlogLogger).set({
      connect: { mcp_proposal: because ?? "proposed" },
    });
    if (because) {
      return { proposed: false as const, because };
    }
    yield* tellConnections;
    return { proposed: true as const, id, host };
  })
);

export const mcpServersDismissLive = implement(
  mcpServersDismiss,
  ({ proposal }) =>
    onePress(
      Effect.gen(function* dismiss() {
        const until = (yield* Clock.currentTimeMillis) + month;
        const { before, after } = yield* updateRegistry((book) => {
          const item = proposalFrom(book, proposal);
          if (!item) {
            return book;
          }
          return {
            ...book,
            open: book.open.filter(({ id }) => id !== proposal),
            dismissed: { ...book.dismissed, [digest(item.address)]: until },
          };
        });
        if (before === after) {
          return yield* refusal("changed");
        }
        (yield* EvlogLogger).set({ connect: { mcp_proposal: "dismissed" } });
        yield* tellConnections;
        return { dismissed: true as const };
      })
    )
);
