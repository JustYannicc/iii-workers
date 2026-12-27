import { Schema } from "effect";

import { Namespace } from "./namespace.ts";

/** The functions of one ability: without every one of `needs` a device doesn't have it. */
interface Functions {
  readonly more: readonly string[];
  readonly needs: readonly string[];
}

// Ids of iii's own workers wherever one does the job. Left out on purpose: functions that change a
// worker's settings, serve its console pages, keep a chat's history, or need calls of the device's own.
const TABLE = {
  files: {
    more: [
      "coder::delete-file",
      "coder::info",
      "coder::move",
      "coder::search",
      "coder::tree",
      "coder::update-file",
      "shell::fs::chmod",
      "shell::fs::grep",
      "shell::fs::ls",
      "shell::fs::mkdir",
      "shell::fs::mv",
      "shell::fs::rm",
      "shell::fs::sed",
      "shell::fs::stat",
      "shell::fs::write",
    ],
    needs: ["coder::create-file", "coder::list-folder", "coder::read-file"],
  },
  load: {
    more: [
      "system::disks",
      "system::gpus",
      "system::history",
      "system::interfaces",
      "system::sensors",
      "system::volumes",
    ],
    needs: ["system::snapshot"],
  },
  run: {
    more: [
      "shell::exec_bg",
      "shell::kill",
      "shell::list",
      "shell::on-job-finished",
      "shell::status",
    ],
    needs: ["shell::exec"],
  },
  screen: {
    more: [
      "computer::displays",
      "computer::find",
      "computer::observe",
      "computer::sessions::list",
    ],
    needs: [
      "computer::act",
      "computer::screenshot",
      "computer::sessions::start",
      "computer::sessions::stop",
    ],
  },
} as const satisfies Readonly<Record<string, Functions>>;

export const Ability = Schema.Literals(["files", "load", "run", "screen"]);
type AbilityName = typeof Ability.Type;

const names = Ability.literals;

/** Every function a device with these abilities may register, by exact id: the list its key gets. */
export const registersFor = (
  abilities: readonly AbilityName[]
): readonly string[] =>
  names
    .flatMap((name) =>
      abilities.includes(name)
        ? [...TABLE[name].needs, ...TABLE[name].more]
        : []
    )
    .toSorted();

export const DeviceEntry = Schema.Struct({
  /** What its key lets it offer. Anything else in its namespace is not the device's. */
  abilities: Schema.Array(Ability).check(Schema.isMinLength(1)),
  kind: Schema.Literals(["server", "computer", "phone", "tv"]),
  name: Schema.NonEmptyString.check(Schema.isMaxLength(40)),
  namespace: Namespace.check(
    Schema.makeFilter((value) => value !== "default", {
      expected: "a namespace of the device's own",
    })
  ),
});
type Entry = typeof DeviceEntry.Type;

export const Device = Schema.Struct({
  abilities: Schema.Array(
    Schema.Struct({
      ability: Ability,
      functions: Schema.Array(Schema.String),
    })
  ).annotate({
    description:
      "What it offers right now. Call a function with this device's namespace.",
  }),
  kind: DeviceEntry.fields.kind,
  name: DeviceEntry.fields.name,
  namespace: DeviceEntry.fields.namespace,
  state: Schema.Literals(["connected", "away"]).annotate({
    description:
      "Away: asleep, switched off or not on the network. A call to it is refused and not kept for later.",
  }),
});

/** One row of `engine::functions::list` or `engine::workers::list`, as far as it matters here. */
interface FunctionRow {
  readonly function_id: string;
  readonly namespace: string;
}
interface WorkerRow {
  readonly namespace: string;
}

const offered = (entry: Entry, registered: ReadonlySet<string>) =>
  names
    .filter((name) => entry.abilities.includes(name))
    .filter((name) => TABLE[name].needs.every((id) => registered.has(id)))
    .map((ability) => ({
      ability,
      functions: registersFor([ability]).filter((id) => registered.has(id)),
    }));

/**
 * The person's devices as the engine sees them now. Only listed devices exist: a namespace nobody
 * put on the list is not reported, whatever it registers.
 */
export const describeDevices = (
  entries: readonly Entry[],
  engine: {
    readonly functions: readonly FunctionRow[];
    readonly workers: readonly WorkerRow[];
  }
): readonly (typeof Device.Type)[] =>
  entries.map((entry) => {
    const { kind, name, namespace } = entry;
    const connected = engine.workers.some(
      (worker) => worker.namespace === namespace
    );
    const registered = new Set(
      engine.functions
        .filter((row) => row.namespace === namespace)
        .map((row) => row.function_id)
    );
    return {
      abilities: connected ? offered(entry, registered) : [],
      kind,
      name,
      namespace,
      state: connected ? "connected" : "away",
    };
  });
