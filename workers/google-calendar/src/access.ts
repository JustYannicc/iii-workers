import { given } from "connect/service";
// Who a calendar is shared with, and the account's colours and settings.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  deleteRule,
  getColors,
  getRule,
  getSetting,
  listRules,
  listSettings,
  shareCalendar,
  updateRule,
} from "./access-contracts.ts";
import { PRIMARY } from "./events.ts";
import {
  Colors,
  GoogleRule,
  GoogleSetting,
  RuleList,
  SettingList,
} from "./google-resources.ts";
import { V3 } from "./google.ts";
import type { At } from "./google.ts";
import { service } from "./service.ts";

// Settings come 250 to a page; there are a few dozen.
const MOST_SETTING_PAGES = 5;

const aclAt = (calendarId: string | undefined, ruleId?: string): At => ({
  params: { calendarId: calendarId ?? PRIMARY, ruleId },
  path: `${V3}/calendars/{calendarId}/acl${ruleId === undefined ? "" : "/{ruleId}"}`,
});

const ruleOf = (rule: typeof GoogleRule.Type) => ({
  id: rule.id,
  role: rule.role,
  scope_type: rule.scope.type,
  scope_value: rule.scope.value ?? null,
});

// The role and the kind of scope, never whom: a rule's id and value name a person.
const logRule = (role: string, scopeType?: string) =>
  Effect.gen(function* log() {
    (yield* EvlogLogger).set({ acl: given({ role, scope_type: scopeType }) });
  });

export const listRulesLive = implement(listRules, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const page = yield* service
      .send({
        account: input.account,
        method: "GET",
        ...aclAt(input.calendar_id),
        query: { maxResults: input.limit, pageToken: input.page_token },
      })
      .pipe(service.as(RuleList));
    const rules = (page.items ?? []).map(ruleOf);
    log.set({ acl: { rules: rules.length } });
    return { next_page_token: page.nextPageToken ?? null, rules };
  })
);

export const getRuleLive = implement(getRule, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      ...aclAt(input.calendar_id, input.rule_id),
    })
    .pipe(service.as(GoogleRule), Effect.map(ruleOf))
);

export const shareCalendarLive = implement(shareCalendar, (input) =>
  logRule(input.role, input.scope_type).pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        body: {
          role: input.role,
          scope: given({ type: input.scope_type, value: input.scope_value }),
        },
        method: "POST",
        ...aclAt(input.calendar_id),
        query: { sendNotifications: input.notify },
      })
    ),
    service.as(GoogleRule),
    Effect.map(ruleOf)
  )
);

export const updateRuleLive = implement(updateRule, (input) =>
  logRule(input.role).pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        body: { role: input.role },
        method: "PATCH",
        ...aclAt(input.calendar_id, input.rule_id),
        query: { sendNotifications: input.notify },
      })
    ),
    service.as(GoogleRule),
    Effect.map(ruleOf)
  )
);

export const deleteRuleLive = implement(deleteRule, (input) =>
  service
    .send({
      account: input.account,
      method: "DELETE",
      ...aclAt(input.calendar_id, input.rule_id),
    })
    .pipe(Effect.as({ rule_id: input.rule_id }))
);

const listOf = (map: typeof Colors.Type.calendar) =>
  Object.entries(map ?? {}).map(([id, each]) => ({ id, ...each }));

export const getColorsLive = implement(getColors, (input) =>
  service
    .send({ account: input.account, method: "GET", path: `${V3}/colors` })
    .pipe(
      service.as(Colors),
      Effect.map((colors) => ({
        calendar: listOf(colors.calendar),
        event: listOf(colors.event),
      }))
    )
);

export const listSettingsLive = implement(listSettings, (input) =>
  Effect.gen(function* list() {
    const settings: (typeof GoogleSetting.Type)[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MOST_SETTING_PAGES; page += 1) {
      const answer: typeof SettingList.Type = yield* service
        .send({
          account: input.account,
          method: "GET",
          path: `${V3}/users/me/settings`,
          query: { maxResults: 250, pageToken },
        })
        .pipe(service.as(SettingList));
      settings.push(...(answer.items ?? []));
      pageToken = answer.nextPageToken;
      if (pageToken === undefined) {
        break;
      }
    }
    return {
      settings: settings.map(({ id, value }) => ({ id, value })),
    };
  })
);

export const getSettingLive = implement(getSetting, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      params: { id: input.id },
      path: `${V3}/users/me/settings/{id}`,
    })
    .pipe(
      service.as(GoogleSetting),
      Effect.map(({ id, value }) => ({ id, value }))
    )
);
