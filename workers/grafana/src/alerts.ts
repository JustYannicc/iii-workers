// Grafana's own alerting: rules and their state (the Prometheus-style rules API, which any role
// that sees alerts may read), one rule in full (the provisioning API), the alerts firing now and
// silences on them (Grafana's built-in Alertmanager).
import { Clock, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  createSilence,
  expireSilence,
  getAlertRule,
  listAlertRules,
  listAlerts,
  SilenceTooLong,
} from "./contracts.ts";
import { exprOf, text } from "./fields.ts";
import { handedOver } from "./handed-over.ts";
import { exactly, heldTo } from "./held.ts";
import { grafana } from "./service.ts";
import { settings } from "./settings.ts";
import { Labels } from "./shapes.ts";
import type { Matcher } from "./shapes.ts";

const maybeLabels = Schema.optionalKey(Schema.NullOr(Labels));
const ALERTMANAGER = "/api/alertmanager/grafana/api/v2";

const RawRule = Schema.Struct({
  alerts: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ state: Schema.optionalKey(Schema.String) }))
    )
  ),
  health: Schema.String,
  labels: maybeLabels,
  lastError: Schema.optionalKey(Schema.String),
  lastEvaluation: Schema.optionalKey(Schema.String),
  name: Schema.String,
  query: Schema.String,
  state: Schema.optionalKey(Schema.String),
  // Instances per state, from Grafana 10 on, sent when the instances themselves are not.
  totals: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Int))
  ),
  type: Schema.String,
  uid: Schema.optionalKey(Schema.String),
});
const Rules = Schema.Struct({
  data: Schema.Struct({
    groups: Schema.Array(
      Schema.Struct({
        file: Schema.String,
        name: Schema.String,
        rules: Schema.Array(RawRule),
      })
    ),
  }),
});

export const listAlertRulesLive = implement(
  listAlertRules,
  ({ account, state }) =>
    Effect.gen(function* listAlertRulesHandler() {
      const log = yield* EvlogLogger;
      const { data } = yield* grafana
        .send({
          account,
          method: "GET",
          path: "/api/prometheus/grafana/api/v1/rules",
          // From Grafana 10 the rules come filtered by state and without their instances, only
          // counted; older Grafanas ignore both and are filtered and counted here. Recovering is
          // known only from Grafana 12, and refused before, so it is filtered here.
          query: {
            limit_alerts: 0,
            state: state === "recovering" ? undefined : state,
          },
        })
        .pipe(grafana.as(Rules));
      const rules = data.groups.flatMap((group) =>
        group.rules
          // Recording rules have no state to read.
          .filter((rule) => rule.type === "alerting")
          .map((rule) => {
            const lastError = text(rule.lastError);
            return {
              // Listed instances are in every state, Normal ones too; Alerting (NoData) and
              // Alerting (Error) fire as well.
              firing:
                rule.totals?.alerting ??
                (rule.alerts ?? []).filter(
                  (alert) => alert.state?.startsWith("Alerting") === true
                ).length,
              // `file` is the folder's title in this API.
              folder: group.file,
              group: group.name,
              health: rule.health,
              labels: rule.labels ?? {},
              ...(lastError === undefined ? {} : { lastError }),
              ...(rule.lastEvaluation === undefined
                ? {}
                : { lastEvaluation: rule.lastEvaluation }),
              name: rule.name,
              query: rule.query,
              state: rule.state ?? "inactive",
              ...(rule.uid === undefined ? {} : { uid: rule.uid }),
            };
          })
          .filter((rule) => state === undefined || rule.state === state)
      );
      log.set({ grafana: { rules: rules.length, state } });
      return yield* handedOver(listAlertRules, { rules });
    })
);

const RawRuleDefinition = Schema.Struct({
  annotations: maybeLabels,
  condition: Schema.String,
  data: Schema.Array(
    Schema.Struct({
      datasourceUid: Schema.String,
      model: Schema.Record(Schema.String, Schema.Unknown),
      refId: Schema.String,
    })
  ),
  folderUID: Schema.String,
  for: Schema.String,
  isPaused: Schema.optionalKey(Schema.Boolean),
  labels: maybeLabels,
  ruleGroup: Schema.String,
  title: Schema.String,
  uid: Schema.String,
});

export const getAlertRuleLive = implement(getAlertRule, ({ account, uid }) =>
  Effect.gen(function* getAlertRuleHandler() {
    const log = yield* EvlogLogger;
    const rule = yield* grafana
      .send({
        account,
        method: "GET",
        params: { uid },
        path: `/api/v1/provisioning/alert-rules/{uid}`,
      })
      .pipe(grafana.as(RawRuleDefinition));
    log.set({ grafana: { rule: uid } });
    return yield* handedOver(getAlertRule, {
      annotations: rule.annotations ?? {},
      condition: rule.condition,
      folderUid: rule.folderUID,
      for: rule.for,
      group: rule.ruleGroup,
      labels: rule.labels ?? {},
      paused: rule.isPaused ?? false,
      queries: rule.data.map(({ datasourceUid, model, refId }) => {
        const expr = exprOf(model);
        return {
          datasourceUid,
          ...(expr === undefined ? {} : { expr }),
          model,
          refId,
        };
      }),
      title: rule.title,
      uid: rule.uid,
    });
  })
);

const RawAlert = Schema.Struct({
  annotations: maybeLabels,
  endsAt: Schema.String,
  fingerprint: Schema.String,
  generatorURL: Schema.optionalKey(Schema.String),
  labels: Labels,
  startsAt: Schema.String,
  status: Schema.Struct({
    silencedBy: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
    state: Schema.String,
  }),
});

export const listAlertsLive = implement(
  listAlerts,
  ({ account, labels, silenced }) =>
    Effect.gen(function* listAlertsHandler() {
      const log = yield* EvlogLogger;
      const found = yield* grafana
        .send({
          account,
          method: "GET",
          path: `${ALERTMANAGER}/alerts`,
          query: { active: true, silenced: silenced ?? true },
        })
        .pipe(grafana.as(Schema.Array(RawAlert)));
      // Matched here rather than with Alertmanager's filter, which takes one query key per label.
      const wanted = Object.entries(labels ?? {});
      const alerts = found
        .filter((alert) =>
          wanted.every(([name, value]) => alert.labels[name] === value)
        )
        .map((alert) => {
          const url = text(alert.generatorURL);
          return {
            annotations: alert.annotations ?? {},
            endsAt: alert.endsAt,
            fingerprint: alert.fingerprint,
            labels: alert.labels,
            silencedBy: alert.status.silencedBy ?? [],
            startsAt: alert.startsAt,
            state: alert.status.state,
            ...(url === undefined ? {} : { url }),
          };
        });
      log.set({ grafana: { alerts: alerts.length } });
      return yield* handedOver(listAlerts, { alerts });
    })
);

export const createSilenceLive = implement(createSilence, (input) =>
  Effect.gen(function* createSilenceHandler() {
    yield* requirePersonApproval(createSilence);
    const log = yield* EvlogLogger;
    const { longestSilenceHours, silenceAuthor } = yield* settings.get;
    if (input.minutes > longestSilenceHours * 60) {
      return yield* new SilenceTooLong({
        hours: longestSilenceHours,
        minutes: input.minutes,
      });
    }
    const now = yield* Clock.currentTimeMillis;
    const startsAt = new Date(now).toISOString();
    const endsAt = new Date(now + input.minutes * 60_000).toISOString();
    const { silenceID } = yield* exactly({
      account: input.account,
      body: {
        comment: input.comment,
        createdBy: input.createdBy ?? silenceAuthor,
        endsAt,
        matchers: input.matchers.map((matcher) => ({
          isEqual: matcher.equal ?? true,
          isRegex: matcher.regex ?? false,
          name: matcher.name,
          value: matcher.value,
        })),
        startsAt,
      },
      method: "POST",
      path: `${ALERTMANAGER}/silences`,
    }).pipe(grafana.as(Schema.Struct({ silenceID: Schema.String })));
    log.set({ grafana: { minutes: input.minutes, silence: silenceID } });
    return { endsAt, id: silenceID };
  })
);

const RawSilence = Schema.Struct({
  comment: Schema.optionalKey(Schema.String),
  endsAt: Schema.String,
  id: Schema.String,
  matchers: Schema.Array(
    Schema.Struct({
      isEqual: Schema.optionalKey(Schema.Boolean),
      isRegex: Schema.Boolean,
      name: Schema.String,
      value: Schema.String,
    })
  ),
});

const inOrder = (matchers: readonly (typeof Matcher.Type)[]) =>
  matchers
    .map(({ equal = true, name, regex = false, value }) =>
      JSON.stringify([name, equal, regex, value])
    )
    .toSorted();

export const expireSilenceLive = implement(expireSilence, (input) =>
  Effect.gen(function* expireSilenceHandler() {
    yield* requirePersonApproval(expireSilence);
    const log = yield* EvlogLogger;
    const { account, id } = input;
    const now = yield* exactly({
      account,
      method: "GET",
      params: { id },
      path: `${ALERTMANAGER}/silence/{id}`,
    }).pipe(grafana.as(RawSilence));
    const before = {
      comment: now.comment ?? "",
      endsAt: now.endsAt,
      matchers: now.matchers.map(({ isEqual, isRegex, name, value }) => ({
        // Older Alertmanagers know only equal ones, and leave this out.
        equal: isEqual ?? true,
        name,
        regex: isRegex,
        value,
      })),
    };
    // As it is, or as a read hands it back, with what may be a secret left out of both.
    const isSame = (one: (typeof expireSilence.output.Type)["before"]) =>
      one.comment === input.comment_now &&
      JSON.stringify(inOrder(one.matchers)) ===
        JSON.stringify(inOrder(input.matchers_now));
    const answer = yield* handedOver(expireSilence, { before, id });
    yield* heldTo("silence", isSame(before) || isSame(answer.before));
    yield* exactly({
      account,
      method: "DELETE",
      params: { id },
      path: `${ALERTMANAGER}/silence/{id}`,
    });
    log.set({ grafana: { silence: id } });
    return answer;
  })
);
