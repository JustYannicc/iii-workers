/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The handlers for contact groups (labels in Google Contacts) and their members.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo, NotTheirLabel, NoWayBack } from "./asks.ts";
import {
  Changed,
  createGroup,
  deleteGroup,
  describeDeleteGroup,
  getGroup,
  getGroups,
  listGroups,
  modifyMembers,
  updateGroup,
} from "./contracts.ts";
import type { Group, GroupWithMembers } from "./contracts.ts";
import { deleteGroupLine } from "./lines.ts";
import { personAt } from "./people.ts";
import { GooglePerson } from "./person.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

const Text = Schema.optionalKey(Schema.String);

// https://developers.google.com/people/api/rest/v1/contactGroups#ContactGroup
const ContactGroup = Schema.Struct({
  etag: Text,
  formattedName: Text,
  groupType: Text,
  memberCount: Schema.optionalKey(Schema.Int),
  memberResourceNames: Schema.optionalKey(Schema.Array(Schema.String)),
  metadata: Schema.optionalKey(Schema.Struct({ updateTime: Text })),
  name: Text,
  resourceName: Schema.String,
});
type ContactGroup = typeof ContactGroup.Type;

/** What a group is read with: everything but clientData, which is for apps. */
const GROUP_FIELDS = "groupType,memberCount,metadata,name";

/** Google keeps at most this many contacts in one account. */
const MOST_CONTACTS = 25_000;

const groupOf = (group: ContactGroup): Group => ({
  etag: group.etag ?? null,
  member_count: group.memberCount ?? null,
  name: group.formattedName ?? group.name ?? null,
  resource_name: group.resourceName,
  type: group.groupType === "SYSTEM_CONTACT_GROUP" ? "system" : "user",
  updated_at: group.metadata?.updateTime ?? null,
});

const withMembers = (group: ContactGroup): GroupWithMembers => ({
  ...groupOf(group),
  members: group.memberResourceNames ?? [],
});

/** A group by resource name (contactGroups/<id>): its id in params, and a method of it in `suffix`. */
const groupAt = (resourceName: string, suffix = "") => ({
  params: { group: resourceName.slice("contactGroups/".length) },
  path: `/v1/contactGroups/{group}${suffix}`,
});

const readGroup = (
  account: string | undefined,
  resourceName: string,
  members: number
) =>
  service
    .send({
      account,
      method: "GET",
      ...groupAt(resourceName),
      query: { groupFields: GROUP_FIELDS, maxMembers: members },
    })
    .pipe(service.as(ContactGroup));

/** The groups of Google's own that take contacts; the others only let them go. */
const TAKES_BACK = new Set([
  "contactGroups/myContacts",
  "contactGroups/starred",
]);

/** Fails with NoWayBack unless a contact taken out of the group can be put back into it. */
const letsBackIn = (name: string, { groupType }: ContactGroup) =>
  TAKES_BACK.has(name) || groupType === "USER_CONTACT_GROUP"
    ? Effect.void
    : Effect.fail(new NoWayBack({ group: name }));

/** The same for every group named, each looked at once. */
export const letBackIn = (
  account: string | undefined,
  names: readonly string[]
) =>
  Effect.forEach(
    new Set(names.filter((name) => !TAKES_BACK.has(name))),
    (name) =>
      readGroup(account, name, 0).pipe(
        Effect.flatMap((group) => letsBackIn(name, group))
      ),
    { concurrency: 8, discard: true }
  );

export const listGroupsLive = implement(listGroups, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    // https://developers.google.com/people/api/rest/v1/contactGroups/list#response-body
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/contactGroups",
        query: {
          groupFields: GROUP_FIELDS,
          pageSize: input.limit ?? 100,
          pageToken: input.page_token,
        },
      })
      .pipe(
        service.as(
          Schema.Struct({
            contactGroups: Schema.optionalKey(Schema.Array(ContactGroup)),
            nextPageToken: Text,
            totalItems: Schema.optionalKey(Schema.Int),
          })
        )
      );
    const groups = (answer.contactGroups ?? []).map(groupOf);
    log.set({ groups: { listed: groups.length } });
    return {
      groups,
      next_page_token: answer.nextPageToken ?? null,
      total: answer.totalItems ?? null,
    };
  })
);

export const getGroupLive = implement(getGroup, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const group = yield* readGroup(
      input.account,
      input.resource_name,
      input.members_limit ?? 100
    );
    log.set({ groups: { resource_name: input.resource_name } });
    return withMembers(group);
  })
);

// contactGroups:batchGet takes the names as a repeated query parameter, which connect cannot send
// yet, so each group is read on its own, a few at a time.
export const getGroupsLive = implement(getGroups, (input) =>
  Effect.gen(function* getMany() {
    const log = yield* EvlogLogger;
    const answers = yield* Effect.forEach(
      input.resource_names,
      (name) =>
        readGroup(input.account, name, input.members_limit ?? 100).pipe(
          Effect.map((group) => ({ group: withMembers(group) })),
          // Only a name Google does not know is missing; any other refusal is the caller's.
          Effect.catchTag("ServiceRefused", (refused) =>
            refused.status === 404
              ? Effect.succeed({
                  missing: { reason: refused.message, resource_name: name },
                })
              : Effect.fail(refused)
          )
        ),
      { concurrency: 8 }
    );
    const groups = answers.flatMap((each) =>
      "group" in each ? [each.group] : []
    );
    const missing = answers.flatMap((each) =>
      "missing" in each ? [each.missing] : []
    );
    log.set({
      groups: { asked: input.resource_names.length, missing: missing.length },
    });
    return { groups, missing };
  })
);

export const createGroupLive = implement(createGroup, (input) =>
  Effect.gen(function* create() {
    yield* takesAll(createGroup, input);
    const log = yield* EvlogLogger;
    const group = yield* service
      .send({
        account: input.account,
        body: {
          contactGroup: { name: input.name },
          readGroupFields: "groupType,metadata,name",
        },
        method: "POST",
        path: "/v1/contactGroups",
      })
      .pipe(service.as(ContactGroup));
    log.set({ groups: { created: group.resourceName } });
    return groupOf(group);
  })
);

export const updateGroupLive = implement(updateGroup, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updateGroup, input);
    const log = yield* EvlogLogger;
    log.set({ groups: { resource_name: input.resource_name } });
    // The group's etag goes with the change; a caller's etag that is not the group's refuses it.
    const current = yield* readGroup(input.account, input.resource_name, 0);
    if (input.etag !== undefined && input.etag !== current.etag) {
      return yield* new Changed({ resource_name: input.resource_name });
    }
    // Without its name now, the group could not be named back.
    const before = yield* Effect.succeed(current).pipe(
      service.as(Schema.Struct({ name: Schema.String }))
    );
    const group = yield* service
      .send({
        account: input.account,
        body: {
          contactGroup: {
            etag: current.etag,
            name: input.name,
            resourceName: input.resource_name,
          },
          readGroupFields: GROUP_FIELDS,
          updateGroupFields: "name",
        },
        method: "PUT",
        ...groupAt(input.resource_name),
      })
      .pipe(service.as(ContactGroup));
    return { ...groupOf(group), before };
  })
);

export const deleteGroupLive = implement(deleteGroup, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteGroup);
    yield* takesAll(deleteGroup, input);
    const log = yield* EvlogLogger;
    const members = new Set(input.members);
    // One more than named, so that one who came in meanwhile is seen.
    const found = yield* readGroup(
      input.account,
      input.resource_name,
      input.delete_contacts === true ? members.size + 1 : 0
    );
    if (found.groupType !== "USER_CONTACT_GROUP") {
      return yield* new NotTheirLabel({ group: input.resource_name });
    }
    const now = withMembers(found);
    yield* heldTo(
      "other_group",
      now.name === input.name &&
        now.member_count === input.member_count &&
        (input.delete_contacts !== true ||
          (now.members.length === members.size &&
            now.members.every((each) => members.has(each))))
    );
    yield* service.send({
      account: input.account,
      method: "DELETE",
      ...groupAt(input.resource_name),
      query: { deleteContacts: input.delete_contacts ?? false },
    });
    log.set({
      groups: {
        deleted: input.resource_name,
        with_contacts: input.delete_contacts ?? false,
      },
    });
    return { deleted: input.resource_name };
  })
);

export const describeDeleteGroupLive = describing(
  describeDeleteGroup,
  deleteGroupLine
);

/** How many contacts are asked one by one which groups they are in. */
const MOST_ASKED = 100;

/** Whether a contact is in a group, by its own word; one Google does not know is in none. */
const isMember = (account: string | undefined, group: string, name: string) =>
  service
    .send({
      account,
      method: "GET",
      ...personAt(name),
      query: {
        personFields: "memberships",
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    })
    .pipe(
      service.as(GooglePerson),
      Effect.map(({ memberships = [] }) =>
        memberships.some(
          ({ contactGroupMembership }) =>
            contactGroupMembership?.contactGroupResourceName === group
        )
      ),
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status === 404 ? Effect.succeed(false) : Effect.fail(refused)
      )
    );

export const modifyMembersLive = implement(modifyMembers, (input) =>
  Effect.gen(function* modify() {
    yield* takesAll(modifyMembers, input);
    const log = yield* EvlogLogger;
    const add = input.add ?? [];
    const remove = input.remove ?? [];
    const now = yield* readGroup(input.account, input.group, MOST_CONTACTS);
    if (remove.length > 0) {
      yield* letsBackIn(input.group, now);
    }
    const members = new Set(now.memberResourceNames);
    // Google gives a group's count beside its members: fewer than that, or no count, is not known
    // to be all of them.
    const isAll =
      now.memberCount !== undefined && members.size >= now.memberCount;
    const named = [...new Set([...add, ...remove])];
    // Google may leave the count out, for a label without members perhaps: then each contact is asked.
    const asked =
      isAll || named.length > MOST_ASKED
        ? []
        : yield* Effect.filter(
            named,
            (name) => isMember(input.account, input.group, name),
            { concurrency: 8 }
          );
    const isKnown = isAll || named.length <= MOST_ASKED;
    // https://developers.google.com/people/api/rest/v1/contactGroups.members/modify#response-body
    const answer = yield* service
      .send({
        account: input.account,
        body: { resourceNamesToAdd: add, resourceNamesToRemove: remove },
        method: "POST",
        ...groupAt(input.group, "/members:modify"),
      })
      .pipe(
        service.as(
          Schema.Struct({
            canNotRemoveLastContactGroupResourceNames: Schema.optionalKey(
              Schema.Array(Schema.String)
            ),
            notFoundResourceNames: Schema.optionalKey(
              Schema.Array(Schema.String)
            ),
          })
        )
      );
    log.set({
      groups: {
        added: add.length,
        removed: remove.length,
        resource_name: input.group,
      },
    });
    return {
      kept: answer.canNotRemoveLastContactGroupResourceNames ?? [],
      not_found: answer.notFoundResourceNames ?? [],
      were_in: isKnown
        ? named.filter((each) => members.has(each) || asked.includes(each))
        : null,
    };
  })
);
