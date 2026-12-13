// Spaces and their members. A change sends only what the caller gave, with an update mask naming
// exactly those fields, so nothing else in the space or member is reset.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  batchUpdateMembers,
  createMember,
  createSpace,
  deleteMember,
  endConference,
  getMember,
  getSpace,
  listMembers,
  updateMember,
  updateSpace,
} from "./contracts.ts";
import { GoogleMember, GoogleSpace, memberOf, spaceOf } from "./google.ts";
import { below, getOne, getPage, note, pageOf, paths } from "./request.ts";
import { service } from "./service.ts";
import type { SpaceConfigInput } from "./shared.ts";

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
const Member = service.as(GoogleMember);

export const createSpaceLive = implement(createSpace, ({ account, config }) =>
  service
    .send({
      account,
      body: config === undefined ? {} : { config: configOf(config).config },
      method: "POST",
      path: "/v2/spaces",
    })
    .pipe(
      Space,
      Effect.map(spaceOf),
      Effect.tap((space) => note({ space: space.id }))
    )
);

// The space's id goes on the wide event, never a meeting code: a code is enough to join.
export const getSpaceLive = implement(getSpace, ({ account, space_id }) =>
  getOne(account, paths.space(space_id), GoogleSpace).pipe(
    Effect.map(spaceOf),
    Effect.tap((space) => note({ space: space.id }))
  )
);

export const updateSpaceLive = implement(
  updateSpace,
  ({ account, config, space_id }) => {
    const changes = configOf(config);
    return note({ space: space_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: { config: changes.config },
          method: "PATCH",
          ...paths.space(space_id),
          // The contract asks for at least one setting, so the mask is never empty: without one
          // Google would change every field of the body.
          query: { updateMask: changes.mask },
        })
      ),
      Space,
      Effect.map(spaceOf)
    );
  }
);

export const endConferenceLive = implement(
  endConference,
  ({ account, space_id }) =>
    note({ space: space_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: {},
          method: "POST",
          ...below(paths.space(space_id), ":endActiveConference"),
        })
      ),
      Effect.as({ space_id })
    )
);

export const listMembersLive = implement(listMembers, (input) =>
  note({ space: input.space_id }).pipe(
    Effect.andThen(
      getPage(
        input,
        below(paths.space(input.space_id), "/members"),
        "members",
        GoogleMember
      )
    ),
    Effect.map(({ items, next_page_token }) => ({
      members: items.map(memberOf),
      next_page_token,
    }))
  )
);

export const getMemberLive = implement(
  getMember,
  ({ account, member_id, space_id }) =>
    note({ member: member_id, space: space_id }).pipe(
      Effect.andThen(
        getOne(account, paths.member(space_id, member_id), GoogleMember)
      ),
      Effect.map(memberOf)
    )
);

export const createMemberLive = implement(
  createMember,
  ({ account, email, role, space_id }) =>
    note({ space: space_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: role === undefined ? { email } : { email, role },
          method: "POST",
          ...below(paths.space(space_id), "/members"),
        })
      ),
      Member,
      Effect.map(memberOf),
      Effect.tap((member) => note({ member: member.id }))
    )
);

export const updateMemberLive = implement(
  updateMember,
  ({ account, member_id, role, space_id }) =>
    note({ member: member_id, space: space_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: { role },
          method: "PATCH",
          ...paths.member(space_id, member_id),
          query: { updateMask: "role" },
        })
      ),
      Member,
      Effect.map(memberOf)
    )
);

export const batchUpdateMembersLive = implement(
  batchUpdateMembers,
  ({ account, members, space_id }) =>
    note({ count: members.length, space: space_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          body: {
            requests: members.map(({ member_id, role }) => ({
              member: { name: `spaces/${space_id}/members/${member_id}`, role },
            })),
            // Google takes the mask at the top for every request; one only on each is refused.
            updateMask: "role",
          },
          method: "POST",
          ...below(paths.space(space_id), "/members:batchUpdate"),
        })
      ),
      Effect.flatMap(pageOf("members", GoogleMember)),
      Effect.map(({ items }) => ({ members: items.map(memberOf) }))
    )
);

export const deleteMemberLive = implement(
  deleteMember,
  ({ account, member_id, space_id }) =>
    note({ member: member_id, space: space_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "DELETE",
          ...paths.member(space_id, member_id),
        })
      ),
      Effect.as({ member_id })
    )
);
