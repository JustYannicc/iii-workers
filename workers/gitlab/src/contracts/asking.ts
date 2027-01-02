// What every function that asks the person shares: its failures, its line, and the calls it
// refuses whatever the person says. approval-gate holds a call before this worker sees it, so the
// person may be asked about one that will be refused: its line then says that instead.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { quickActionIn } from "../texts.ts";
import { fieldName, isShown } from "../words.ts";
import { Failure } from "./shapes.ts";

const WHY = {
  also_deletes_its_branch:
    "is set to delete its branch once merged, where this call says it keeps it",
  ambiguous: "is the name of more than one there",
  may_rebase:
    "may rebase its merge requests first, or does not, where this call says otherwise",
  not_found: "was not found under the name this call gives",
  not_its_own:
    "belongs to the group above it, whose every project would change: name that group in the path",
  other_access:
    "keeps other access through a group than this call says, or GitLab does not show all of it",
  other_audience: "can be opened by others than this call says",
  other_checks: "has other checks by now than this call says",
  other_deploys:
    "may deploy to other environments than this call says, or has CI/CD on or off otherwise",
  other_state:
    "exists already, or does not exist, where this call says otherwise",
  reads_otherwise: "reads otherwise than this call says",
  squashes_otherwise:
    "squashes commits, or does not, whatever this call says, or does not say which",
} as const;

/** What a call names besides its number, which is read again before anything changes. */
const What = Schema.Literals([
  "access request",
  "branch rule",
  "group",
  "invitation",
  "issue",
  "job",
  "member",
  "merge request",
  "milestone",
  "pipeline",
  "project",
  "thing its path names",
  "thread",
  "topic",
  "user",
  "variable",
]);

/**
 * A call the person approved names something other than what GitLab has there now. Nothing was
 * changed.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "also_deletes_its_branch",
      "ambiguous",
      "may_rebase",
      "not_found",
      "not_its_own",
      "other_access",
      "other_audience",
      "other_checks",
      "other_deploys",
      "other_state",
      "reads_otherwise",
      "squashes_otherwise",
    ]).annotate({
      description:
        "reads_otherwise: its title, name, branch or first words are not the ones given. not_found: nobody or nothing by that name. not_its_own: a group's, not the project's the path names. ambiguous: several by that name. other_audience: others than the call says can open the file, or the project. other_access: a group gives the member something else than through_groups says. other_checks: the merge request's checks say something else by now than checks, and have not passed. other_deploys: other environments are up by now than deploys_to names, or CI/CD is not off or on as ci_off says: give both as gitlab::mr::view answers them. other_state: replaces says whether the variable exists, and it is the other way round. also_deletes_its_branch: the merge request itself is set to delete its branch, so remove_source_branch: false would not keep it. may_rebase: GitLab may rebase the commits before it merges them, or never does here: give may_rebase as gitlab::mr::view answers it. squashes_otherwise: the project or the merge request settles whether commits are squashed, against what squash says: ask without squash.",
    }),
    what: What,
  }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${WHY[this.reason]}. Read it again and ask with what it says now.`;
  }
}

export const AskFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

export const ASKS = "It runs only after the person approves exactly this call.";

/** What is wrong with a call that no approval helps, or undefined for one that may run. */
export type Wrong<I> = (input: I) => string | undefined;

/** Refuses a text GitLab would carry out commands from. */
export const noCommandIn =
  <I>(textOf: (input: I) => string | undefined): Wrong<I> =>
  (input) =>
    quickActionIn(textOf(input));

const Rest = Schema.Record(Schema.String, Schema.Unknown);
type Fields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
/** A struct as an input: its fields are read to name one it does not take. */
export type Fielded<I> = Schema.Codec<I, unknown> & { readonly fields: Fields };
/** What a caller gave, by name. */
type Given = typeof Rest.Type;

/** What the engine itself puts beside what a caller sent. */
const ENGINES = "_caller_worker_id";

/**
 * Names a field the function does not take. A struct alone drops it in silence, and the call would
 * then do something else than its caller, and the person, were told.
 */
export const otherField = (
  fields: Fields,
  given: Given
): string | undefined => {
  const other = Object.keys(given).find(
    (name) => !Object.hasOwn(fields, name) && name !== ENGINES
  );
  return other === undefined
    ? undefined
    : `it takes no field ${fieldName(other)}, only ${Object.keys(fields).join(", ")}`;
};

/** The same fields, keeping any others beside them. */
export const open = <F extends Fields>(fields: F) =>
  Schema.StructWithRest(Schema.Struct(fields), [Rest]);

/** An input that refuses a field it does not take, by its name. */
export const closed = <I>(input: Fielded<I>) =>
  open(input.fields)
    .check(
      Schema.makeFilter(
        (given: Given) => otherField(input.fields, given) ?? true
      )
    )
    .pipe(Schema.decodeTo(input));

/** Refuses an edit whose every field only names the thing. */
export const changesNothing = (
  given: readonly string[],
  naming: readonly string[]
) =>
  given.every((field) => naming.includes(field) || field === ENGINES)
    ? "it changes nothing: give a field to change"
    : undefined;

const TOO_LONG =
  "the person could not read all of what and whom it names in the 256 characters they are shown";

interface Asks<I, O, E> {
  readonly createsLinkedItem?: true;
  readonly description: string;
  readonly error: WireSchema<E>;
  readonly id: string;
  readonly input: Fielded<I>;
  readonly inputNames?: FunctionSpec<I, O, E>["inputNames"];
  /** What the person approving it reads. */
  readonly line: (input: I) => string;
  readonly output: WireSchema<O>;
  /** What a person calls it. */
  readonly title: string;
}

/** The input with whatever else the caller gave, which the line then names. */
const asGiven = <I>(input: Fielded<I>) =>
  open(input.fields).pipe(Schema.refine(Schema.is(Schema.toType(input))));

/** The function that writes the line approval-gate shows beside a held call. */
const lineOf = <I, O, E>(
  contract: FunctionSpec<I, O, E>,
  line: (input: I) => string,
  whyNot?: (input: I) => string | undefined
) => Object.assign(describeContract(contract, whyNot), { line });

/**
 * A function that sends and asks first, and the one that writes its line for the person. `wrong`
 * refuses a call whatever the person says, and so does a line longer than they are shown.
 */
export const asking = <I extends Given, O, E>({
  line,
  shorter,
  wrong,
  ...spec
}: Asks<I, O, E> & {
  /** How to say less in one call, for one whose line is too long. */
  readonly shorter?: Wrong<I>;
  readonly wrong?: Wrong<I>;
}) => {
  const whyNot = (input: I) =>
    wrong?.(input) ??
    (isShown(line(input))
      ? undefined
      : `${TOO_LONG}: ${shorter?.(input) ?? "name less at once"}`);
  const contract = defineFunction<I, O, E>({
    ...spec,
    approvalDescribe: describeId(spec),
    description: `${spec.description} ${ASKS}`,
    input: closed(spec.input).pipe(
      Schema.check(Schema.makeFilter((input: I) => whyNot(input) ?? true))
    ),
    onBehalf: "sends",
  });
  // It takes every call, one that will be refused too: the person may be asked about it.
  const whyRefused = (input: I) =>
    otherField(spec.input.fields, input) ?? whyNot(input);
  return {
    contract,
    describe: lineOf(
      { ...contract, input: asGiven(spec.input) },
      (input) => {
        const why = whyRefused(input);
        return why === undefined ? line(input) : `This will be refused: ${why}`;
      },
      whyRefused
    ),
  };
};

/** What src/no-pipeline.ts looks for, in the words of a contract. */
export const STARTS_NOTHING =
  "no pipeline can start (CI/CD is off in the project, or there is no configuration, no Auto DevOps and no pipeline ever ran), and the project has no fork, no deploy key, no active deploy token and no agent for Kubernetes";

/** The id of the function that asks, for the one that runs in the person's own project alone. */
export const anyOf = (id: string) => `${id}-any`;
/** What a person calls the one that asks. */
export const withApproval = (title: string) => `${title} (asks)`;
/** What the one that asks says of itself beside what both do. */
export const anywhere = (id: string) =>
  `For what ${id} refuses: it does the same in any project.`;

/**
 * The function that runs without asking, only in the person's own project and only `when`: its handler
 * looks first (own.ts), and what it refuses goes to the one with -any.
 */
export const inTheirOwn = <I, O, F = never>({
  description,
  fails,
  id,
  when,
  ...spec
}: {
  readonly createsLinkedItem?: true | undefined;
  readonly description: string;
  /** What it can fail with beside what every one does. */
  readonly fails?: WireSchema<F> | undefined;
  readonly id: string;
  readonly input: WireSchema<I>;
  readonly output: WireSchema<O>;
  readonly title: string;
  /** What else has to hold, in words: the conditions its handler looks for. */
  readonly when?: string | undefined;
}) => {
  const plainly = Schema.Union([Failure, NotWhatWasApproved]);
  const only = `a private project of the person's own namespace that nobody else is in or invited to, that is no fork, and that has no integration, webhook or push mirror${when === undefined ? "" : `, and only when ${when}`}`;
  return defineFunction({
    ...spec,
    description: `${description} Runs without asking, only in ${only}. Otherwise it refuses with status 403 and changes nothing: call ${anyOf(id)} with the same input.`,
    error: fails === undefined ? plainly : Schema.Union([plainly, fails]),
    id,
    onBehalf: "nobody_else",
  });
};

/**
 * Two functions for one change, since an approval gate sees which is called, not with what: `own`
 * keeps the id and runs in the person's own project, the one with -any asks, and does it anywhere.
 * Both take the same input, so a refused call is made again as it was.
 */
export const split = <I extends Given, O, F = never>({
  fails,
  when,
  ...spec
}: Omit<Parameters<typeof asking<I, O, never>>[0], "error"> & {
  /** What both can fail with beside what every one does. */
  readonly fails?: WireSchema<F>;
  readonly when?: string;
}) => {
  const { createsLinkedItem, description, id, output, title, wrong } = spec;
  return {
    ...asking({
      ...spec,
      description: `${description} ${anywhere(id)}`,
      error:
        fails === undefined ? AskFailure : Schema.Union([AskFailure, fails]),
      id: anyOf(id),
      title: withApproval(title),
    }),
    own: inTheirOwn({
      createsLinkedItem,
      description,
      fails,
      id,
      input: closed(spec.input).pipe(
        Schema.check(Schema.makeFilter((given: I) => wrong?.(given) ?? true))
      ),
      output,
      title,
      when,
    }),
  };
};

/** A function that cannot act: the mark of what it would be, and why it refuses every call. */
export const refused = <I, O, E>({
  line,
  ...spec
}: Asks<I, O, E> & {
  readonly onBehalf: "administers" | "sends";
  readonly refuses: string;
}) => {
  const contract = defineFunction<I, O, E>({
    ...spec,
    approvalDescribe: describeId(spec),
  });
  return { contract, describe: lineOf(contract, line) };
};
