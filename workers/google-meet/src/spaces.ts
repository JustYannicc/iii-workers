// Meeting spaces and the call going on in one. A change sends only what the caller gave, with an
// update mask naming exactly those fields, so nothing else in the space is reset.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  AsksFirst,
  heldTo,
  NotWhatWasApproved,
  RecordsByItself,
} from "./asks.ts";
import {
  createAnySpace,
  createSpace,
  describeCreateAnySpace,
  describeEndConference,
  describeUpdateSpace,
  endConference,
  getSpace,
  updateSpace,
} from "./contracts.ts";
import {
  conferenceOf,
  GoogleConference,
  GoogleSpace,
  spaceOf,
} from "./google.ts";
import { below, getOne, note, paths } from "./request.ts";
import { service } from "./service.ts";
import { BY_ITSELF, madeWith, SpaceConfigInput } from "./shared.ts";
import {
  createSpaceLine,
  endConferenceLine,
  LIMITS,
  recordsItself,
  updateSpaceLine,
} from "./space-lines.ts";
import { describing, takesAll } from "./takes.ts";

// Where each setting sits in Google's Space, under config.
const FIELDS: Readonly<Record<keyof SpaceConfigInput, string>> = {
  access_type: "accessType",
  attendance_report: "attendanceReportGenerationType",
  auto_recording: "artifactConfig.recordingConfig.autoRecordingGeneration",
  auto_smart_notes: "artifactConfig.smartNotesConfig.autoSmartNotesGeneration",
  auto_transcription:
    "artifactConfig.transcriptionConfig.autoTranscriptionGeneration",
  chat_restriction: "moderationRestrictions.chatRestriction",
  default_join_as_viewer: "moderationRestrictions.defaultJoinAsViewerType",
  entry_point_access: "entryPointAccess",
  moderation: "moderation",
  present_restriction: "moderationRestrictions.presentRestriction",
  reaction_restriction: "moderationRestrictions.reactionRestriction",
};

interface Tree {
  readonly [key: string]: Tree | string;
}

// The tree with `value` at the dotted `path`, keeping what else is there.
const placed = (tree: Tree, path: string, value: string): Tree => {
  const dot = path.indexOf(".");
  if (dot === -1) {
    return { ...tree, [path]: value };
  }
  const head = path.slice(0, dot);
  const under = tree[head];
  return {
    ...tree,
    [head]: placed(
      typeof under === "object" ? under : {},
      path.slice(dot + 1),
      value
    ),
  };
};

/** Google's nested config for the settings given, and the mask naming each of them. */
export const configOf = (given: SpaceConfigInput) => {
  let config: Tree = {};
  const mask: string[] = [];
  for (const [field, where] of Object.entries(FIELDS)) {
    const value = Object.entries(given).find(([key]) => key === field)?.[1];
    if (value !== undefined) {
      config = placed(config, where, value);
      mask.push(`config.${where}`);
    }
  }
  return {
    config,
    mask: mask.toSorted((a, b) => a.localeCompare(b)).join(","),
  };
};

const Space = service.as(GoogleSpace);

const make = Effect.fnUntraced(function* make(
  account: string | undefined,
  given?: SpaceConfigInput
) {
  const config = madeWith(given);
  const space = yield* service
    .send({
      account,
      body: { config: configOf(config).config },
      method: "POST",
      path: "/v2/spaces",
    })
    .pipe(Space, Effect.map(spaceOf));
  yield* note({ space: space.id });
  const settings = BY_ITSELF.filter(
    (field) => config[field] !== "ON" && space.config[field] === "ON"
  );
  if (settings.length > 0) {
    return yield* new RecordsByItself({ settings, space_id: space.id });
  }
  return space;
});

export const createSpaceLive = implement(createSpace, (input) =>
  Effect.gen(function* create() {
    yield* takesAll(createSpace, input);
    if (recordsItself(input.config)) {
      return yield* new AsksFirst({
        function_id: createAnySpace.id,
        reason: "records",
      });
    }
    return yield* make(input.account, input.config);
  })
);

export const createAnySpaceLive = implement(createAnySpace, (input) =>
  Effect.gen(function* create() {
    yield* requirePersonApproval(createAnySpace);
    yield* takesAll(createAnySpace, input);
    return yield* make(input.account, input.config);
  })
);

// The space's id goes on the wide event, never a meeting code: a code is enough to join.
export const getSpaceLive = implement(getSpace, ({ account, space_id }) =>
  getOne(account, paths.space(space_id), GoogleSpace).pipe(
    Effect.map(spaceOf),
    Effect.tap((space) => note({ space: space.id }))
  )
);

export interface OnMeeting {
  readonly account?: string | undefined;
  readonly meeting_code_now: string;
  readonly space_id: string;
}

/** The space as Google has it, once it has the id given and the code the person knows it by. */
export const readMeeting = Effect.fnUntraced(function* readMeeting({
  account,
  meeting_code_now,
  space_id,
}: OnMeeting) {
  const now = yield* getOne(account, paths.space(space_id), GoogleSpace);
  const { id, meeting_code } = spaceOf(now);
  // What the call gave could be a code, so only Google's own id is logged.
  yield* note({ space: id });
  yield* heldTo("not_its_id", id, space_id);
  yield* heldTo("other_meeting", meeting_code, meeting_code_now);
  return now;
});

const isConfig = Schema.is(SpaceConfigInput);
/** Whether a call can say this value of a setting: Google may have words this worker does not know. */
const isKnown = (field: string, value: string | null | undefined) =>
  isConfig({ [field]: value });

export const updateSpaceLive = implement(updateSpace, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateSpace);
    yield* takesAll(updateSpace, input);
    const { account, config, config_now, space_id } = input;
    const space = yield* readMeeting(input);
    const now = new Map(Object.entries(spaceOf(space).config));
    for (const [field, said] of Object.entries(config_now)) {
      const value = now.get(field) ?? null;
      yield* heldTo(
        "other_settings",
        isKnown(field, value) ? value : null,
        said
      );
    }
    // Host controls bring the other limits with them, so one the call leaves out is one that Google
    // does not say either.
    const unread = LIMITS.filter(
      (field) =>
        config.moderation === "ON" &&
        config[field] === undefined &&
        config_now[field] === undefined &&
        now.get(field) !== null
    );
    if (unread.length > 0) {
      const canBeSaid = unread.every((field) => isKnown(field, now.get(field)));
      return yield* new NotWhatWasApproved({
        reason: canBeSaid ? "other_settings" : "not_told",
      });
    }
    const changes = configOf(config);
    return yield* service
      .send({
        account,
        body: { config: changes.config },
        method: "PATCH",
        ...paths.space(space_id),
        // The contract asks for at least one setting, so the mask is never empty: without one
        // Google would change every field of the body.
        query: { updateMask: changes.mask },
      })
      .pipe(Space, Effect.map(spaceOf));
  })
);

export const endConferenceLive = implement(endConference, (input) =>
  Effect.gen(function* end() {
    yield* requirePersonApproval(endConference);
    yield* takesAll(endConference, input);
    const { account, conference_id, space_id, started_now } = input;
    const space = yield* readMeeting(input);
    // Google leaves activeConference out when nobody is in the space, and ending nothing would
    // answer as if it had ended the call.
    if (space.activeConference === undefined) {
      return yield* new NotWhatWasApproved({ reason: "no_call" });
    }
    yield* heldTo(
      "other_call",
      spaceOf(space).active_conference_id,
      conference_id
    );
    const call = yield* getOne(
      account,
      paths.conference(conference_id),
      GoogleConference
    ).pipe(Effect.map(conferenceOf));
    yield* heldTo("other_call", call.started_at, started_now);
    yield* service.send({
      account,
      body: {},
      method: "POST",
      ...below(paths.space(space_id), ":endActiveConference"),
    });
    return { space_id };
  })
);

export const describeSpacesLive = [
  describing(describeCreateAnySpace, createSpaceLine),
  describing(describeUpdateSpace, updateSpaceLine),
  describing(describeEndConference, endConferenceLine),
] as const;
