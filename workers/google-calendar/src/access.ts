import { given } from "connect/service";
// Who a calendar is shared with, and the account's colours and settings.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  deleteRule,
  describeDeleteRule,
  describeShare,
  describeUpdateRule,
  getColors,
  getRule,
  getSetting,
  listRules,
  listSettings,
  shareCalendar,
  updateRule,
} from "./access-contracts.ts";
import { heldTo } from "./asks.ts";
import { deleteRuleLine, shareLine, updateRuleLine } from "./calendar-lines.ts";
import {
  Colors,
  GoogleRule,
  GoogleSetting,
  RuleList,
  SettingList,
} from "./google-resources.ts";
import { V3 } from "./google.ts";
import { service } from "./service.ts";
import { aclAt, isCalled } from "./sharing.ts";
import { lineFor } from "./words.ts";

// Settings come 250 to a page; there are a few dozen.
const MOST_SETTING_PAGES = 5;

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

const readRule = (input: typeof getRule.input.Type) =>
  service
    .send({
      account: input.account,
      method: "GET",
      ...aclAt(input.calendar_id, input.rule_id),
    })
    .pipe(service.as(GoogleRule));

export const getRuleLive = implement(getRule, (input) =>
  readRule(input).pipe(Effect.map(ruleOf))
);

export const shareCalendarLive = implement(shareCalendar, (input) =>
  Effect.gen(function* sharing() {
    yield* requirePersonApproval(shareCalendar);
    yield* logRule(input.role, input.scope_type);
    yield* isCalled(input.account, input.calendar_id, input.calendar_name);
    return yield* service
      .send({
        account: input.account,
        body: {
          role: input.role,
          scope: given({ type: input.scope_type, value: input.scope_value }),
        },
        method: "POST",
        ...aclAt(input.calendar_id),
        query: { sendNotifications: input.notify },
      })
      .pipe(service.as(GoogleRule), Effect.map(ruleOf));
  })
);

export const updateRuleLive = implement(updateRule, (input) =>
  Effect.gen(function* changing() {
    yield* requirePersonApproval(updateRule);
    yield* logRule(input.role);
    yield* isCalled(input.account, input.calendar_id, input.calendar_name);
    const { role } = yield* readRule(input);
    yield* heldTo("sharing rule", "other_role", role === input.role_now);
    return yield* service
      .send({
        account: input.account,
        body: { role: input.role },
        method: "PATCH",
        ...aclAt(input.calendar_id, input.rule_id),
        query: { sendNotifications: input.notify },
      })
      .pipe(service.as(GoogleRule), Effect.map(ruleOf));
  })
);

export const deleteRuleLive = implement(deleteRule, (input) =>
  Effect.gen(function* stopping() {
    yield* requirePersonApproval(deleteRule);
    yield* isCalled(input.account, input.calendar_id, input.calendar_name);
    yield* service.send({
      account: input.account,
      method: "DELETE",
      ...aclAt(input.calendar_id, input.rule_id),
    });
    return { rule_id: input.rule_id };
  })
);

export const describeShareLive = implementDescription(
  describeShare,
  (input: typeof shareCalendar.input.Type) => lineFor(shareLine(input))
);
export const describeUpdateRuleLive = implementDescription(
  describeUpdateRule,
  (input: typeof updateRule.input.Type) => lineFor(updateRuleLine(input))
);
export const describeDeleteRuleLive = implementDescription(
  describeDeleteRule,
  (input: typeof deleteRule.input.Type) => lineFor(deleteRuleLine(input))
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
