// What Operations' things are called now: alerts, teams, schedules, everything that is called or
// calls, and what stands in the place a call changes.
import { one, several, textAt, textsAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { switchName } from "../shows/maintenance.ts";
import { NAMELESS } from "../shows/named.ts";
import { refsAt } from "../shows/ops.ts";
import type { Ref } from "../shows/ops.ts";
import { LIKE, MAY, MAY_NOT } from "../shows/rights.ts";
import { OPS } from "../site.ts";
import { all, has, idAt, idsAt, known, named, people, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

type Reading = Effect.Effect<string | undefined, Fails, Needs>;

const nameAt = (
  at: Site,
  path: string,
  params: Readonly<Record<string, string>>
): Reading =>
  at.send({ method: "GET", params, path: `${OPS}${path}` }).pipe(
    service.as(Schema.Struct({ name: text })),
    Effect.map(({ name }) => known(name))
  );

/** A team by its id: Operations lists all of a site's at once. */
const teamAt = (at: Site, team: string): Reading =>
  at.send({ method: "GET", path: `${OPS}/teams` }).pipe(
    service.as(Schema.Array(Schema.Struct({ teamId: text, teamName: text }))),
    Effect.map((teams) =>
      known(teams.find(({ teamId }) => teamId === team)?.teamName)
    )
  );

export const teamName = (field = "teamId"): Reads =>
  one({
    description:
      "The team's name (jira-service-management::ops::get-teams, teamName).",
    of: [field],
    read: (given, at) => teamAt(at, idAt(given, field)),
    when: has(field),
  });

const NOT_FOUND = 404;

/** An escalation, by its id alone: one of the call's team, else one of the whole site. */
const escalationAt = (at: Site, escalation: string, team: string): Reading => {
  const ofTheSite = nameAt(at, "/escalations/{escalation}", { escalation });
  return team === ""
    ? ofTheSite
    : nameAt(at, "/teams/{team}/escalations/{escalation}", {
        escalation,
        team,
      }).pipe(
        Effect.catchTag("ServiceRefused", (refused) =>
          refused.status === NOT_FOUND ? ofTheSite : Effect.fail(refused)
        )
      );
};

/** What one of the things a call names by kind and id is called; undefined for a kind nobody knows. */
const nameOf = (at: Site, { id, kind }: Ref, team: string): Reading => {
  switch (kind) {
    case "user": {
      return people([id], at).pipe(Effect.map((found) => found?.[0]));
    }
    case "team": {
      return teamAt(at, id);
    }
    case "schedule": {
      return nameAt(at, "/schedules/{schedule}", { schedule: id });
    }
    case "escalation": {
      return escalationAt(at, id, team);
    }
    case "integration": {
      return nameAt(at, "/integrations/{integration}", { integration: id });
    }
    case "sync": {
      return nameAt(at, "/syncs/{sync}", { sync: id });
    }
    case "policy": {
      return team === ""
        ? nameAt(at, "/alerts/policies/{policy}", { policy: id })
        : nameAt(at, "/teams/{team}/policies/{policy}", { policy: id, team });
    }
    default: {
      return Effect.succeed(undefined);
    }
  }
};

/** Everyone and everything a call names by kind and id at `paths`, in order. */
export const theirNames = (...paths: readonly string[]): Reads =>
  several({
    count: (given) => refsAt(given, paths).length,
    description:
      "What each person, team, schedule, escalation, integration, sync or policy the call names by its id is called, in the order of the call; left out when it names none.",
    of: paths.map((path) => `${path}.id`),
    read: (given, at) =>
      Effect.forEach(refsAt(given, paths), (ref) =>
        nameOf(at, ref, idAt(given, "teamId"))
      ).pipe(Effect.map(all)),
  });

const Alert = Schema.Struct({
  message: text,
  priority: text,
  responders: Schema.optionalKey(
    Schema.NullOr(Schema.Array(Schema.Struct({ id: text, type: text })))
  ),
  tinyId: text,
});
const alertAt = (at: Site, given: Given, field: string) =>
  at
    .send({
      method: "GET",
      params: { alert: idAt(given, field) },
      path: `${OPS}/alerts/{alert}`,
    })
    .pipe(service.as(Alert));

/** An alert by its short number and its message: several can say the same. */
export const alertName = (field = "id"): Reads =>
  one({
    description:
      "The alert's short number, then its message, as in: #1791 Disk full (jira-service-management::ops::get-alert-with-id, tinyId and message).",
    of: [field],
    read: (given, at) =>
      alertAt(at, given, field).pipe(
        Effect.map(({ message, tinyId }) => {
          const number = known(tinyId);
          const said = known(message);
          return number === undefined || said === undefined
            ? undefined
            : `#${number} ${said}`;
        })
      ),
  });

export const priorityNow: Reads = one({
  description: "The alert's priority now, such as P3.",
  of: [],
  read: (given, at) =>
    alertAt(at, given, "id").pipe(
      Effect.map(({ priority }) => known(priority))
    ),
});

/** The escalation an alert is moved along: one of a team it already goes to, else the site's. */
export const escalationOfAlert: Reads = one({
  description:
    "The escalation's name (jira-service-management::ops::list-escalation of the alert's teams, or ::list-global-escalations).",
  of: ["body.escalationId"],
  read: (given, at) =>
    Effect.gen(function* escalationName() {
      const escalation = idAt(given, "body.escalationId");
      const { responders } = yield* alertAt(at, given, "id");
      const teams = (responders ?? []).flatMap(({ id, type }) =>
        type === "team" ? (known(id) ?? []) : []
      );
      for (const team of teams) {
        const found = yield* nameAt(
          at,
          "/teams/{team}/escalations/{escalation}",
          { escalation, team }
        ).pipe(
          Effect.catchTag("ServiceRefused", (refused) =>
            refused.status === NOT_FOUND
              ? Effect.succeed(undefined)
              : Effect.fail(refused)
          )
        );
        if (found !== undefined) {
          return found;
        }
      }
      return yield* escalationAt(at, escalation, "");
    }),
});

const Notes = Schema.Struct({
  links: Schema.optionalKey(Schema.NullOr(Schema.Struct({ next: text }))),
  values: Schema.Array(Schema.Struct({ id: text, note: text })),
});
const PAGE = 100;

/** A note as it is, looked for page by page: Atlassian answers one only within its alert's. */
export const noteAt = (given: Given, at: Site) =>
  Effect.gen(function* findsNote() {
    let after: string | undefined;
    for (;;) {
      const { links, values } = yield* at
        .send({
          method: "GET",
          params: { alert: idAt(given, "alertId") },
          path: `${OPS}/alerts/{alert}/notes`,
          query: { after, size: PAGE },
        })
        .pipe(service.as(Notes));
      const found = values.find(({ id }) => id === idAt(given, "id"));
      const next = new URLSearchParams(links?.next?.split("?")[1]).get("after");
      if (found !== undefined || next === null || next === after) {
        return known(found?.note);
      }
      after = next;
    }
  });

export const noteNow: Reads = one({
  description:
    "What the note says now, whole (jira-service-management::ops::get-alert-notes).",
  of: ["id"],
  read: noteAt,
});

const thing = (
  what: string,
  path: string,
  fields: Readonly<Record<string, string>>,
  when?: (given: Given) => boolean
): Reads =>
  named(
    what,
    Object.values(fields),
    (at, given) =>
      at.send({
        method: "GET",
        params: idsAt(given, fields),
        path: `${OPS}${path}`,
      }),
    when
  );

const OF_NO_TEAM = ", WHOLE SITE";
/** A schedule's name as a call carries it, taken apart: its own, and whether it is no team's. */
export const scheduleSaid = (name: string) => ({
  isOfNoTeam: name.endsWith(OF_NO_TEAM),
  schedule: name.endsWith(OF_NO_TEAM)
    ? name.slice(0, -OF_NO_TEAM.length)
    : name,
});
export const scheduleName = (field = "scheduleId"): Reads =>
  one({
    description: `The schedule's name (jira-service-management::ops::list-schedules); for one without a teamId then "${OF_NO_TEAM}", as in: Nights${OF_NO_TEAM}`,
    of: [field],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { schedule: idAt(given, field) },
          path: `${OPS}/schedules/{schedule}`,
        })
        .pipe(
          service.as(Schema.Struct({ name: text, teamId: text })),
          Effect.map(({ name, teamId }) => {
            const called = known(name);
            return called === undefined || (known(teamId) ?? "") !== ""
              ? called
              : `${called}${OF_NO_TEAM}`;
          })
        ),
  });
export const rotationName: Reads = thing(
  "The rotation's name (jira-service-management::ops::list-rotations).",
  "/schedules/{schedule}/rotations/{rotation}",
  { rotation: "id", schedule: "scheduleId" }
);
export const escalationName: Reads = thing(
  "The escalation's name (jira-service-management::ops::list-escalation).",
  "/teams/{team}/escalations/{escalation}",
  { escalation: "id", team: "teamId" }
);
export const routingRuleName: Reads = thing(
  "The routing rule's name (jira-service-management::ops::list-routing-rules).",
  "/teams/{team}/routing-rules/{rule}",
  { rule: "id", team: "teamId" }
);
export const policyName: Reads = thing(
  "The policy's name (jira-service-management::ops::list-team-policies).",
  "/teams/{team}/policies/{policy}",
  { policy: "policyId", team: "teamId" }
);
/** A policy of the whole site. */
export const sitePolicyName: Reads = thing(
  "The policy's name (jira-service-management::ops::list-global-policies).",
  "/alerts/policies/{policy}",
  { policy: "policyId" }
);
export const ownRuleName = (field = "id"): Reads =>
  thing(
    "What the notification rule is called now (jira-service-management::ops::list-notification-rule).",
    "/notification-rules/{rule}",
    { rule: field }
  );
/** Of whom is on call, not of alerts: such a rule has schedules, and no criteria. */
export const OF_SCHEDULES = new Set(["schedule-end", "schedule-start"]);
/** Whether a call puts an own alarm rule on alerts and says nothing of which. */
export const alertsUnsaid = (given: Given) =>
  valueAt(given, "body", "criteria") === undefined &&
  !OF_SCHEDULES.has(textAt(given, "body", "actionType") ?? "");
/** What an own alarm rule tells of now: one of schedules has no conditions a change could keep. */
export const ruleTellsOf: Reads = one({
  description:
    "What the notification rule tells of now, its actionType as in: create-alert (jira-service-management::ops::get-notification-rule). Only for a call that gives an actionType of alerts and no criteria: one that told of schedules until now has no conditions to keep.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { rule: idAt(given, "id") },
        path: `${OPS}/notification-rules/{rule}`,
      })
      .pipe(
        service.as(Schema.Struct({ actionType: text })),
        Effect.map(({ actionType }) => known(actionType))
      ),
  when: alertsUnsaid,
});
export const integrationName = (field: string): Reads =>
  thing(
    "The integration's name (jira-service-management::ops::integrations-list).",
    "/integrations/{integration}",
    { integration: field }
  );
export const syncName = (field: string): Reads =>
  thing(
    "The sync's name (jira-service-management::ops::syncs-list).",
    "/syncs/{sync}",
    { sync: field }
  );

/** One of the actions, or groups of them, at `path`, by the id in `field`. */
const actionAt = (
  path: string,
  above: Readonly<Record<string, string>>,
  what: string
) => {
  const action = thing(`The name of the ${what} that moves.`, path, {
    ...above,
    action: "id",
  });
  const successor = thing(`The name of the ${what} it is put beside.`, path, {
    ...above,
    action: "body.successorId",
  });
  return { action, successor };
};
export const integrationActions = actionAt(
  "/integrations/{integration}/actions/{action}",
  { integration: "integrationId" },
  "action"
);
export const syncActions = actionAt(
  "/syncs/{sync}/actions/{action}",
  { sync: "syncId" },
  "action"
);
export const syncGroups = actionAt(
  "/syncs/{sync}/action-groups/{action}",
  { sync: "syncId" },
  "group of actions"
);

/** The rotations an override is for, in the order of the call. */
export const rotationNames: Reads = several({
  count: (given) => textsAt(given, "body", "rotationIds").length,
  description:
    "The name of each rotation of rotationIds, in order; left out when the call names none.",
  of: ["body.rotationIds"],
  read: (given, at) =>
    Effect.forEach(textsAt(given, "body", "rotationIds"), (rotation) =>
      nameAt(at, "/schedules/{schedule}/rotations/{rotation}", {
        rotation,
        schedule: idAt(given, "scheduleId"),
      })
    ).pipe(Effect.map(all)),
});

/** The schedules somebody's own rule is for, in the order of the call. */
export const scheduleNames: Reads = several({
  count: (given) => textsAt(given, "body", "schedules").length,
  description:
    "The name of each schedule of the call, in order; left out when it names none.",
  of: ["body.schedules"],
  read: (given, at) =>
    Effect.forEach(textsAt(given, "body", "schedules"), (schedule) =>
      nameAt(at, "/schedules/{schedule}", { schedule })
    ).pipe(Effect.map(all)),
});

export const Party = Schema.Struct({ id: text, type: text });
const nobody = (type: string | null | undefined) =>
  type === "noone" || type === "none";
export const partyName = (
  at: Site,
  { id, type }: typeof Party.Type,
  team = ""
): Reading =>
  nobody(type)
    ? Effect.succeed("nobody")
    : nameOf(at, { id: id ?? "", kind: type ?? "" }, team);

/**
 * What a thing of an old list is called, NAMELESS where Atlassian has no name for it any more: what
 * is deleted can still stand there, and must not make the list impossible to change.
 */
export const orNameless = (reading: Reading) =>
  reading.pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === NOT_FOUND
        ? Effect.succeed(undefined)
        : Effect.fail(refused)
    ),
    Effect.map((name) => name ?? NAMELESS)
  );

/** Who an override puts on call as it stands. */
export const overrideNow: Reads = one({
  description:
    "Who it puts on call now, by name; nobody when it puts nobody there (jira-service-management::ops::get-override).",
  of: ["alias"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: {
          alias: idAt(given, "alias"),
          schedule: idAt(given, "scheduleId"),
        },
        path: `${OPS}/schedules/{schedule}/overrides/{alias}`,
      })
      .pipe(
        service.as(Schema.Struct({ responder: Party })),
        Effect.flatMap(({ responder }) => partyName(at, responder))
      ),
});

/** Whose alarms a forwarding takes and to whom, as it stands. */
export const forwardingNow: Reads = several({
  count: () => 2,
  description:
    "Whose alarms it takes now, then who gets them, by their names (jira-service-management::ops::get-forwarding).",
  of: ["id"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { rule: idAt(given, "id") },
        path: `${OPS}/forwarding-rules/{rule}`,
      })
      .pipe(
        service.as(Schema.Struct({ fromUserId: text, toUserId: text })),
        Effect.flatMap(({ fromUserId, toUserId }) => {
          const both = all([known(fromUserId), known(toUserId)]);
          return both === undefined
            ? Effect.succeed(undefined)
            : people(both, at);
        })
      ),
});

/** Who takes turns in a rotation as it stands, in their order. */
export const turnsNow: Reads = several({
  description:
    "Everyone who takes turns in it now, by name; nobody for an empty turn (jira-service-management::ops::get-rotation).",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: {
          rotation: idAt(given, "id"),
          schedule: idAt(given, "scheduleId"),
        },
        path: `${OPS}/schedules/{schedule}/rotations/{rotation}`,
      })
      .pipe(
        service.as(Schema.Struct({ participants: Schema.Array(Party) })),
        Effect.flatMap(({ participants }) =>
          Effect.all(participants.map((each) => partyName(at, each)))
        ),
        Effect.map(all)
      ),
});

/** The place something has in its order now. */
export const placeNow = (
  path: string,
  fields: Readonly<Record<string, string>>
): Reads =>
  one({
    description: "Its place now, as Atlassian counts it: 0 is the first.",
    of: [],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: idsAt(given, fields),
          path: `${OPS}${path}`,
        })
        .pipe(
          service.as(
            Schema.Struct({
              order: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
            })
          ),
          Effect.map(({ order }) =>
            (order ?? undefined) === undefined ? undefined : String(order)
          )
        ),
  });

/** A maintenance: the one of the call's team, or of the whole site when the call has no team. */
const maintenanceAt = (at: Site, given: Given) => {
  const maintenance = idAt(given, "id");
  const team = idAt(given, "teamId");
  return at.send(
    team === ""
      ? {
          method: "GET",
          params: { maintenance },
          path: `${OPS}/maintenances/{maintenance}`,
        }
      : {
          method: "GET",
          params: { maintenance, team },
          path: `${OPS}/teams/{team}/maintenances/{maintenance}`,
        }
  );
};

/** A maintenance by what it says of itself; Atlassian gives it no name. */
export const maintenanceName: Reads = one({
  description:
    "What the maintenance says of itself now, its description; empty when it says nothing (jira-service-management::ops::get-team-maintenance or ::get-global-maintenance).",
  of: ["id"],
  read: (given, at) =>
    maintenanceAt(at, given).pipe(
      service.as(Schema.Struct({ description: text })),
      Effect.map(({ description }) => description ?? "")
    ),
});

/** What a maintenance switches off or on now, each by its state, its kind and its name. */
export const switchedNow: Reads = several({
  description:
    "Each integration, sync or policy it switches now: ON or OFF, its kind, its name and the last six characters of its id, or all of a short one, as in: OFF policy Quiet hours (id …1e9b42); one Atlassian has no name for as in: OFF policy (name unknown) (id …1e9b42) (jira-service-management::ops::get-team-maintenance or ::get-global-maintenance, rules: a state of disabled is OFF).",
  of: [],
  read: (given, at) =>
    maintenanceAt(at, given).pipe(
      service.as(
        Schema.Struct({
          rules: Schema.Array(Schema.Struct({ entity: Party, state: text })),
        })
      ),
      Effect.flatMap(({ rules }) =>
        Effect.all(
          rules.map(({ entity, state }) =>
            orNameless(partyName(at, entity, idAt(given, "teamId"))).pipe(
              Effect.map((name) =>
                switchName(state ?? "", {
                  id: entity.id ?? "",
                  kind: entity.type ?? "",
                  name,
                })
              )
            )
          )
        )
      ),
      Effect.map(all)
    ),
});

/** A role of Operations, made by an admin. */
export const roleName: Reads = named(
  "The role's name (jira-service-management::ops::get-roles).",
  ["body.roleId"],
  (at, given) =>
    at.send({
      method: "GET",
      params: { role: idAt(given, "body.roleId") },
      path: `${OPS}/roles/{role}`,
    })
);

const rights = Schema.Array(Schema.String);
/** What a role lets somebody do: the role it is made from, then what it adds and takes away. */
export const roleRights: Reads = several({
  description:
    "What the role allows (jira-service-management::ops::custom-user-roles-get-role): first the role it extends, as in: like user; then each of grantedRights, as in: may alert-create; then each of disallowedRights, as in: may not alert-delete.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { role: idAt(given, "body.roleId") },
        path: `${OPS}/roles/{role}`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            disallowedRights: rights,
            extendedRole: Schema.String,
            grantedRights: rights,
          })
        ),
        Effect.map(({ disallowedRights, extendedRole, grantedRights }) => [
          `${LIKE}${extendedRole}`,
          ...grantedRights.map((right) => `${MAY}${right}`),
          ...disallowedRights.map((right) => `${MAY_NOT}${right}`),
        ])
      ),
});

/** One of the account's own contacts: how it is told, then where. */
export const contactNow: Reads = one({
  description:
    "The contact now: its method, then its address or number, as in: email ada@example.com (jira-service-management::ops::list).",
  of: ["id"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { contact: idAt(given, "id") },
        path: `${OPS}/users/contacts/{contact}`,
      })
      .pipe(
        service.as(Schema.Struct({ method: text, to: text })),
        Effect.map(({ method, to }) =>
          all([known(method), known(to)])?.join(" ")
        )
      ),
});

/** Whose an integration or a sync is: a team's, or every team's. */
export const ownerNow = (path: string, description: string): Reads =>
  one({
    description,
    of: [],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { thing: idAt(given, "id") },
          path: `${OPS}${path}`,
        })
        .pipe(
          service.as(Schema.Struct({ teamId: text })),
          Effect.flatMap(({ teamId }) => {
            const team = known(teamId) ?? "";
            return team === ""
              ? Effect.succeed("the whole site")
              : teamAt(at, team).pipe(
                  Effect.map((name) =>
                    name === undefined ? undefined : `the team ${name}`
                  )
                );
          })
        ),
  });

/** Whether something names a heartbeat of a team, by its own name: Atlassian answers a ping of one there is not. */
export const heartbeatThere: Reads = one({
  description:
    "The heartbeat's name, as jira-service-management::ops::list-heartbeats of its team has it.",
  of: ["name"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { team: idAt(given, "teamId") },
        path: `${OPS}/teams/{team}/heartbeats`,
        query: { name: textAt(given, "name") },
      })
      .pipe(
        service.as(
          Schema.Struct({ values: Schema.Array(Schema.Struct({ name: text })) })
        ),
        Effect.map(({ values }) =>
          known(values.find(({ name }) => name === textAt(given, "name"))?.name)
        )
      ),
});
