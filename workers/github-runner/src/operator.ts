// What whoever runs the engine decides, from the worker's environment:
//
// GITHUB_RUNNER_REPOSITORIES  Whose jobs run here: JSON by full name with GitHub's number of each,
//                             {"owner/name": 123}, the value connect has too
//                             (CONNECT_GITHUB_RUNNER_REPOSITORIES). Connect's is the one that decides.
// GITHUB_RUNNER_SOCKET        Where connect answers with a registration (CONNECT_GITHUB_RUNNER_SOCKET).
// GITHUB_RUNNER_VM            The program that runs one job in a virtual machine of its own: a JSON
//                             list, the command and its arguments (vm.ts says what is asked of it).
// GITHUB_RUNNER_LABEL         What a workflow says in runs-on. Unset: iii.
import { Result, Schema } from "effect";

const FullName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/u)
);
const Repositories = Schema.fromJsonString(
  Schema.Record(FullName, Schema.Int.check(Schema.isGreaterThan(0)))
);
const Command = Schema.fromJsonString(
  Schema.NonEmptyArray(Schema.NonEmptyString)
);
const Label = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,40}$/u)
);

export interface Operator {
  readonly label: string;
  readonly repositories: readonly string[];
  readonly socket: string;
  readonly vm: readonly [string, ...string[]];
}

/** Why the choices can't be used: the variable, never its value. */
export interface NotSetUp {
  readonly problem: string;
}

type Env = Readonly<Record<string, string | undefined>>;

const read = <A>(
  env: Env,
  name: string,
  schema: Schema.Codec<A, string>,
  unset = ""
): Result.Result<A, NotSetUp> => {
  const given = (env[name] ?? "").trim();
  return given === "" && unset === ""
    ? Result.fail({ problem: `${name} is not set` })
    : Result.mapError(
        Schema.decodeUnknownResult(schema, { onExcessProperty: "error" })(
          given === "" ? unset : given
        ),
        () => ({ problem: `${name} does not read` })
      );
};

/** The choices, or what is missing. A worker without them starts all the same, and says so. */
export const readOperator = (env: Env): Result.Result<Operator, NotSetUp> =>
  Result.gen(function* choices() {
    const repositories = yield* read(
      env,
      "GITHUB_RUNNER_REPOSITORIES",
      Repositories
    );
    return {
      label: yield* read(env, "GITHUB_RUNNER_LABEL", Label, "iii"),
      repositories: Object.keys(repositories),
      socket: yield* read(env, "GITHUB_RUNNER_SOCKET", Schema.NonEmptyString),
      vm: yield* read(env, "GITHUB_RUNNER_VM", Command),
    };
  });
