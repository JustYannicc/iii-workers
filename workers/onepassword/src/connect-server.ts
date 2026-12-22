// The store over a 1Password Connect server: it holds its own copy of the vault, so reading a
// secret costs none of a service account's requests. Vault and item ids are the ones the SDK
// uses, so a reference made one way is read the other way.
//
// The copy follows 1Password a moment late. A new item answers 404, to a read and to a delete,
// until the server has synced it, and a deleted one can still be read for as long. So `create`
// answers only once its item reads back, a delete of a just-made item that finds nothing is tried
// again, never taken as done, and an item removed here is gone here at once.
import { Clock, Effect, Option, Schedule, Schema } from "effect";
import type { Scope } from "effect";

import { connectServerAddress, exchange, NoAnswer } from "./connect-http.ts";
import type { Reply, Request } from "./connect-http.ts";
import { StoreFailed } from "./failures.ts";
import type { FailureKind } from "./failures.ts";
import { FIELD, NOTES } from "./item.ts";
import type { ItemStore, Port } from "./store.ts";
import { storeSignedIn, tokenSource } from "./token.ts";

/** How long each step may take, in milliseconds. */
export interface Times {
  /** A read, a listing or a delete, its repeats included. */
  readonly answer: number;
  /**
   * A create, until its item reads back. With a vault lookup before it (`answer`) it ends inside
   * the 8 seconds the secrets worker waits by default.
   */
  readonly create: number;
  /** Between two looks for a new item. */
  readonly look: number;
  /** Between two tries of a request that got no answer, or of a delete that came too early. */
  readonly again: number;
  /** Removing a new item that did not read back in time, after its create was refused. */
  readonly cleanUp: number;
  /** How long after a write the server's copy may still be behind it. */
  readonly behind: number;
}

export const TIMES: Times = {
  again: 250,
  answer: 2500,
  behind: 60_000,
  cleanUp: 60_000,
  create: 5000,
  look: 100,
};

/** How often a request that got no answer is sent again: the server may be starting. */
const TRIES_AGAIN = 2;

const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]+$/u));
const Tags = Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String)));

const Vaults = Schema.Array(
  Schema.Struct({ id: Id, name: Schema.optionalKey(Schema.String) })
);
const Listing = Schema.Array(
  Schema.Struct({
    createdAt: Schema.DateFromString,
    id: Id,
    tags: Tags,
    title: Schema.optionalKey(Schema.String),
    updatedAt: Schema.DateFromString,
    vault: Schema.Struct({ id: Id }),
  })
);
const Item = Schema.Struct({
  fields: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          id: Schema.optionalKey(Schema.String),
          value: Schema.optionalKey(Schema.String),
        })
      )
    )
  ),
  tags: Tags,
});
const Made = Schema.Struct({ id: Id });

const failed = (kind: FailureKind) => new StoreFailed({ kind });
const unreachable = () => failed("connect_server_unreachable");

const BY_STATUS = new Map<number, FailureKind>([
  [401, "auth"],
  [403, "permission"],
  [404, "not_found"],
  [429, "rate_limited"],
]);

/** Whether asking again can help: a token that may not do this never will. */
const mayStillWork = ({ kind }: StoreFailed) =>
  kind !== "auth" && kind !== "permission";

const isOk = ({ status }: Reply) => status >= 200 && status < 300;

/** A refusal by its status alone: what the server wrote beside it goes nowhere. */
const accepted = (reply: Reply): Effect.Effect<Reply, StoreFailed> =>
  isOk(reply)
    ? Effect.succeed(reply)
    : Effect.fail(
        failed(BY_STATUS.get(reply.status) ?? "connect_server_unreachable")
      );

/** The answer as `schema` has it. What did not fit is dropped: it may hold a value. */
const decoded =
  <A>(schema: Schema.Decoder<A>) =>
  ({ body }: Reply): Effect.Effect<A, StoreFailed> =>
    Option.match(
      Schema.decodeUnknownOption(Schema.fromJsonString(schema))(body),
      { onNone: () => Effect.fail(unreachable()), onSome: Effect.succeed }
    );

const vaultPath = (vaultId: string) =>
  `/v1/vaults/${encodeURIComponent(vaultId)}`;
const itemsPath = (vaultId: string) => `${vaultPath(vaultId)}/items`;
const itemPath = (vaultId: string, itemId: string) =>
  `${itemsPath(vaultId)}/${encodeURIComponent(itemId)}`;

interface Server {
  readonly address: URL;
  /** What this process did to an item, while the server's copy may not show it yet. */
  readonly lately: Map<
    string,
    { readonly did: "made" | "removed"; readonly until: number }
  >;
  /** Runs what must outlive the call that started it. */
  readonly inBackground: (work: Effect.Effect<void>) => Effect.Effect<void>;
  readonly times: Times;
}

const operationsOn = (server: Server, token: string) => {
  const { address, lately, times } = server;

  const remember = (itemId: string, did: "made" | "removed") =>
    Effect.gen(function* rememberWrite() {
      const now = yield* Clock.currentTimeMillis;
      for (const [id, { until }] of lately) {
        if (until <= now) {
          lately.delete(id);
        }
      }
      lately.set(itemId, { did, until: now + times.behind });
    });
  const wasLately = (what: "made" | "removed", itemId: string) =>
    Effect.gen(function* recallWrite() {
      const now = yield* Clock.currentTimeMillis;
      const last = lately.get(itemId);
      return last !== undefined && last.did === what && now < last.until;
    });

  /**
   * One request, within `within` milliseconds. One that got no answer is sent again, but a create
   * only when it never left: sent twice, it could make two items.
   */
  const send = (
    request: Pick<Request, "body" | "method" | "path">,
    within: number
  ) =>
    exchange({ ...request, address, token }).pipe(
      Effect.retry({
        schedule: Schedule.spaced(times.again),
        times: TRIES_AGAIN,
        while: ({ sent }) => !sent || request.method !== "POST",
      }),
      Effect.timeoutOrElse({
        duration: within,
        orElse: () => Effect.fail(new NoAnswer({ sent: true })),
      })
    );

  const get = <A>(path: string, schema: Schema.Decoder<A>) =>
    send({ method: "GET", path }, times.answer).pipe(
      Effect.mapError(unreachable),
      Effect.flatMap(accepted),
      Effect.flatMap(decoded(schema))
    );

  /**
   * A request for one item, whose write here the server's copy may not show yet. One removed is
   * gone, whatever the copy still says. One made is looked for again when the copy lacks it, and
   * if it stays missing the server is behind: it is never answered as gone.
   */
  const forItem = <A>(itemId: string, request: Effect.Effect<A, StoreFailed>) =>
    Effect.gen(function* aboutItem() {
      if (yield* wasLately("removed", itemId)) {
        return yield* failed("not_found");
      }
      return yield* request.pipe(
        Effect.retry({
          schedule: Schedule.spaced(times.again),
          while: ({ kind }) =>
            kind === "not_found" ? wasLately("made", itemId) : false,
        }),
        Effect.timeoutOrElse({
          duration: times.answer,
          orElse: () => Effect.fail(unreachable()),
        })
      );
    });

  const removeOnce = (vaultId: string, itemId: string) =>
    send(
      { method: "DELETE", path: itemPath(vaultId, itemId) },
      times.answer
    ).pipe(
      Effect.mapError(unreachable),
      Effect.flatMap(accepted),
      Effect.andThen(remember(itemId, "removed"))
    );

  /** Removes an item whose create was refused, until the server says it is gone. */
  const cleanUp = (vaultId: string, itemId: string) =>
    removeOnce(vaultId, itemId).pipe(
      Effect.retry({
        schedule: Schedule.spaced(times.again),
        while: mayStillWork,
      }),
      Effect.timeoutOrElse({
        duration: times.cleanUp,
        orElse: () => Effect.fail(unreachable()),
      }),
      Effect.onError(() =>
        Effect.logWarning(
          "an item was made but its create was refused, and it could not be confirmed as removed: onepassword::items lists it if it is still there"
        )
      ),
      Effect.ignore
    );

  /** Waits until the item reads back. A token that may not read it will never see it. */
  const readsBack = (vaultId: string, itemId: string, within: number) =>
    send({ method: "GET", path: itemPath(vaultId, itemId) }, within).pipe(
      Effect.mapError(unreachable),
      Effect.flatMap(accepted),
      Effect.retry({
        schedule: Schedule.spaced(times.look),
        while: mayStillWork,
      }),
      Effect.timeoutOrElse({
        duration: within,
        orElse: () => Effect.fail(failed("not_synced")),
      })
    );

  const create: (
    item: Parameters<Port["create"]>[0]
  ) => Effect.Effect<string, StoreFailed> = ({ tags, title, value, vaultId }) =>
    Effect.gen(function* createItem() {
      const started = yield* Clock.currentTimeMillis;
      const reply = yield* send(
        {
          body: JSON.stringify({
            category: "PASSWORD",
            fields: [
              {
                id: FIELD,
                label: FIELD,
                purpose: "PASSWORD",
                type: "CONCEALED",
                value,
              },
              {
                id: "notesPlain",
                label: "notesPlain",
                purpose: "NOTES",
                type: "STRING",
                value: NOTES,
              },
            ],
            tags,
            title,
            vault: { id: vaultId },
          }),
          method: "POST",
          path: itemsPath(vaultId),
        },
        times.create
      ).pipe(
        Effect.mapError(({ sent }) =>
          sent ? failed("create_unconfirmed") : unreachable()
        )
      );
      // The server passes a create on to 1Password: an error of its own does not say none was made.
      if (reply.status >= 500) {
        return yield* failed("create_unconfirmed");
      }
      const { id } = yield* accepted(reply).pipe(
        Effect.flatMap((made) =>
          decoded(Made)(made).pipe(
            Effect.mapError(() => failed("create_unconfirmed"))
          )
        )
      );
      yield* remember(id, "made");
      const spent = (yield* Clock.currentTimeMillis) - started;
      yield* readsBack(vaultId, id, Math.max(0, times.create - spent)).pipe(
        Effect.tapError(() => server.inBackground(cleanUp(vaultId, id)))
      );
      return id;
    });

  const items = (vaultId: string) =>
    Effect.gen(function* listItems() {
      const rows = [];
      for (const item of yield* get(itemsPath(vaultId), Listing)) {
        if (!(yield* wasLately("removed", item.id))) {
          rows.push({
            createdAt: item.createdAt.getTime(),
            id: item.id,
            tags: item.tags ?? [],
            title: item.title ?? "",
            updatedAt: item.updatedAt.getTime(),
            vaultId: item.vault.id,
          });
        }
      }
      return rows;
    });

  return {
    create,
    items,
    read: (vaultId: string, itemId: string) =>
      forItem(
        itemId,
        get(itemPath(vaultId, itemId), Item).pipe(
          Effect.map(({ fields, tags }) => ({
            tags: tags ?? [],
            value: fields?.find((field) => field.id === FIELD)?.value,
          }))
        )
      ),
    remove: (vaultId: string, itemId: string) =>
      forItem(itemId, removeOnce(vaultId, itemId)),
    vaults: Effect.map(get("/v1/vaults", Vaults), (listed) =>
      listed.map(({ id, name }) => ({ id, title: name ?? "" }))
    ),
  };
};

/** What a header can carry. Any other token was never one of 1Password's. */
const SENDABLE = /^[\u0021-\u007E]+$/u;

/** The store over the Connect server at `host`, signed in with the Connect token. */
export const connectServerStore = (host: string, times: Times = TIMES) =>
  Effect.gen(function* openServer(): Effect.fn.Return<
    ItemStore,
    never,
    Scope.Scope
  > {
    const source = yield* tokenSource({
      file: "OP_CONNECT_TOKEN_FILE",
      token: "OP_CONNECT_TOKEN",
    });
    const address = connectServerAddress(host);
    if (address === undefined) {
      return {
        ...storeSignedIn(
          () => ({ problem: "connect_server_address_invalid" }),
          undefined
        ),
        through: "connect_server",
      };
    }
    const scope = yield* Effect.scope;
    const run = Effect.runPromiseWith(yield* Effect.context());
    const server: Server = {
      address,
      inBackground: (work) => Effect.asVoid(Effect.forkIn(work, scope)),
      lately: new Map(),
      times,
    };
    // Asks the server nothing: whether it answers is for the first call to find out.
    const open = async (token: string): Promise<Port> => {
      if (!SENDABLE.test(token)) {
        throw failed("auth");
      }
      const on = operationsOn(server, token);
      return await Promise.resolve({
        create: async (item) => await run(on.create(item)),
        items: async (vaultId) => await run(on.items(vaultId)),
        read: async (vaultId, itemId) => await run(on.read(vaultId, itemId)),
        remove: async (vaultId, itemId) => {
          await run(on.remove(vaultId, itemId));
        },
        vaults: async () => await run(on.vaults),
      });
    };
    return {
      ...storeSignedIn(source.read, open),
      through: "connect_server",
    };
  });
