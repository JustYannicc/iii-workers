// The home layer on a test worker, for a backend's tests and the layer's own: its functions, the
// engine's function list answered from the provider implementations a test serves, and every
// smart-home::on-change it raises collected.
//
//   import { withHome } from "smart-home/testing";
//   const { run } = withHome([infoLive, statesLive, reachLive, actLive]);
//   const result = await run(call(listStates, {}));
import { Effect, Layer, Schema } from "effect";
import type { Types } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  decide,
  guard,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { EvlogLogger, IIIWorker, Implementation } from "iii-effect";
import {
  deleteObject,
  headObject,
  presignUrl,
} from "iii-effect-adapters/storage";

import manifest from "../package.json" with { type: "json" };
import { onChange } from "./contracts/events.ts";
import { parseProviderId } from "./contracts/provider.ts";
import { functions } from "./functions.ts";
import { HOME_PICTURES_BUCKET_DEFAULT, HomeMachine } from "./machine.ts";
import { setWhenPresent } from "./model.ts";
import { listFunctions } from "./router.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";

// A backend's real providers need the worker to call through, and whatever `provide` gives them.
// oxlint-disable-next-line typescript/no-explicit-any -- stand-ins of any contract
type Served<R> = Implementation<any, any, any, IIIWorker | EvlogLogger | R>;

/** Settings over the defaults; `sensitive` over the default rules, one rule at a time. */
export type SettingsOverride = Partial<Omit<Settings, "sensitive">> & {
  sensitive?: Partial<Settings["sensitive"]>;
};

const isChange = Schema.is(onChange.input);
const storageAddress = (bucket: string, key: string) => `${bucket}\u0000${key}`;

/** A picture stored by the in-memory storage worker used in home tests. */
export interface HomeStoredObject {
  readonly body: Uint8Array;
  readonly bucket: string;
  readonly content_type: string;
  readonly key: string;
  readonly last_modified: string;
  readonly size: number;
}

/** The storage worker stand-in shared by a home layer and the backend it calls. */
export class HomeTestStorage {
  readonly #objects = new Map<string, HomeStoredObject>();

  get(bucket: string, key: string) {
    return this.#objects.get(storageAddress(bucket, key));
  }

  put(
    bucket: string,
    key: string,
    {
      body,
      content_type,
      last_modified = new Date().toISOString(),
    }: {
      readonly body: Uint8Array;
      readonly content_type: string;
      readonly last_modified?: string;
    }
  ) {
    this.#objects.set(storageAddress(bucket, key), {
      body: Uint8Array.from(body),
      bucket,
      content_type,
      key,
      last_modified,
      size: body.byteLength,
    });
  }

  remove(bucket: string, key: string) {
    return this.#objects.delete(storageAddress(bucket, key));
  }
}

/** How a test's layer differs from the plain one. */
export interface HomeOptions {
  /** Settings over the defaults. */
  readonly settings?: SettingsOverride;
  /** The name the engine gives the test worker's calls: the layer's own unless given. */
  readonly workerName?: string;
  /** Who the test's own calls come from, as the engine names them (the agent harness). */
  readonly caller?: { readonly worker: string };
  /** How many raises of smart-home::on-change fail, as the engine reports a failed call. */
  readonly failRaises?: number;
  readonly discoveryFails?: boolean;
  readonly observed?: boolean;
  /** The in-memory storage worker shared with a fake backend, when it stores pictures. */
  readonly storage?: HomeTestStorage;
  /** The machine's HOME_PICTURES_BUCKET value, supplied through HomeMachine in tests. */
  readonly picturesBucket?: string;
  /** The machine's HOME_BACKENDS: the providers' backends unless given. */
  readonly backends?: readonly string[];
  /**
   * The guard on, with this stand-in for the rules answering `rules::decide`. Absent: no guard,
   * as before, and handlers see no verdict.
   */
  readonly rules?: (
    asked: typeof decide.input.Type
  ) => typeof decide.output.Type;
}

/**
 * The layer on a test worker with a backend's providers, which need what `provide` gives them (a
 * connection to the backend).
 */
export const withHomeOver = <R>(
  provide: Layer.Layer<R, never, IIIWorker>,
  providers: readonly Served<R>[] = [],
  {
    caller,
    failRaises = 0,
    discoveryFails = false,
    observed = true,
    settings: override = {},
    storage: suppliedStorage,
    picturesBucket = HOME_PICTURES_BUCKET_DEFAULT,
    workerName = manifest.name,
    backends,
    rules,
  }: HomeOptions = {}
) => {
  let failing = failRaises;
  const events: WideEvent[] = [];
  const state = memoryState();
  const presigns: (typeof presignUrl.input.Type)[] = [];
  const raised: (typeof onChange.input.Type)[] = [];
  const objectStore = suppliedStorage ?? new HomeTestStorage();
  const ids = providers.map((each) => each.spec.id);
  const defaults = Schema.decodeUnknownSync(settings.schema)({});
  const current = settings.of({
    ...defaults,
    timeoutSeconds: 2,
    ...override,
    sensitive: { ...defaults.sensitive, ...override.sensitive },
  });
  const engine = serve(
    implement(listFunctions, () =>
      Effect.succeed({ functions: ids.map((function_id) => ({ function_id })) })
    ),
    // iii's storage worker stand-in signs URLs and stores what the backend puts there.
    // As storage 0.2.8: a PUT is signed for one Content-Type, and refused without one.
    implement(presignUrl, (request) => {
      presigns.push(request);
      const { bucket, content_type, expires_in_seconds, key, method } = request;
      return method === "PUT" && content_type === undefined
        ? Effect.die(new Error("INVALID_PRESIGN_PARAMS"))
        : Effect.succeed({
            expires_at: new Date(
              Date.now() + expires_in_seconds * 1000
            ).toISOString(),
            url: `https://storage.example.com/${bucket}/${key}?method=${method}${content_type === undefined ? "" : `&type=${content_type}`}`,
          });
    }),
    implement(headObject, ({ bucket, key }) => {
      const object = objectStore.get(bucket, key);
      return object === undefined
        ? Effect.die(new Error("OBJECT_NOT_FOUND"))
        : Effect.succeed({
            content_type: object.content_type,
            etag: "e1",
            last_modified: object.last_modified,
            size: object.size,
          });
    }),
    implement(deleteObject, ({ bucket, key }) =>
      Effect.sync(() => ({ deleted: objectStore.remove(bucket, key) }))
    ),
    ...(rules === undefined
      ? []
      : [implement(decide, (asked) => Effect.sync(() => rules(asked)))]),
    ...providers
  );
  const options: Types.Mutable<NonNullable<Parameters<typeof testLayer>[0]>> = {
    // Every smart-home::on-change raised, as observers would receive it.
    observed: (id) => observed && id === onChange.id,
    intercept: (sent, proceed) => {
      if (discoveryFails && sent.functionId === listFunctions.id) {
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId: sent.functionId,
            message: "Discovery timed out",
          })
        );
      }
      if (
        sent.functionId !== "smart-home::on-change" ||
        !isChange(sent.payload)
      ) {
        return proceed;
      }
      if (failing > 0) {
        failing -= 1;
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId: sent.functionId,
            message: "no observer answered",
          })
        );
      }
      raised.push(sent.payload);
      return proceed;
    },
    name: workerName,
    onEvent: (event) => {
      events.push(event);
    },
    // One state worker for every call the test makes, as on an engine.
    state,
  };
  setWhenPresent(options, "caller", caller);
  const worker = functions.pipe(
    Layer.provide(current),
    Layer.provide(rules === undefined ? Layer.empty : guard()),
    Layer.provide(
      Layer.succeed(HomeMachine, {
        backends:
          backends ??
          ids.flatMap((id) => {
            const parsed = parseProviderId(id);
            return parsed === undefined ? [] : [parsed.backend];
          }),
        picturesBucket,
      })
    ),
    Layer.provideMerge(engine.pipe(Layer.provide(provide))),
    Layer.provideMerge(testLayer(options))
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(worker)));
  const runWithTestClock = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker | TestClock.TestClock>
  ) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(
        Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer())))
      )
    );
  return {
    events,
    presigns,
    raised,
    run,
    runWithTestClock,
    storage: objectStore,
  };
};

/** The layer on a test worker with providers that need nothing beyond the worker. */
export const withHome = (
  providers: readonly Served<never>[] = [],
  options: HomeOptions = {}
) => withHomeOver(Layer.empty, providers, options);
