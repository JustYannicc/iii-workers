// What Grafana has, in the shapes its API describes, with made-up uids: what an approved call names,
// read before anything changes.
import type { Answer } from "connect/testing";

import type { Has } from "./gate.ts";
import { ok } from "./harness.ts";

const gone: Answer = { body: { message: "not found" }, status: 404 };

/** Grafana's answers to every read; `called` is the name each thing has. */
export const world = (called = "Platform"): Has => {
  const point = {
    disableResolveMessage: false,
    name: called,
    settings: {
      addresses: called === "Platform" ? "bo@example.com" : "x",
      message: "Look at {{ .CommonLabels }}",
    },
    type: "email",
    uid: "cp1",
  };
  const rule = { isPaused: false, labels: {}, title: called, uid: "r1" };
  const answers = new Map<string, Answer>([
    [
      "/api/alertmanager/grafana/api/v2/silence/s2",
      ok({
        comment: called,
        endsAt: "2026-12-08T12:00:00Z",
        id: "s2",
        matchers: [
          {
            isEqual: true,
            isRegex: false,
            name: "alertname",
            value: "Disk full",
          },
        ],
        status: { state: "active" },
      }),
    ],
    [
      "/api/annotations/7",
      ok({ id: 7, tags: ["deploy", "old"], text: called }),
    ],
    [
      "/api/dashboards/uid/d1",
      ok({
        dashboard: {
          panels: [{ id: 3, title: "Latency", type: "timeseries" }],
          title: called,
          uid: "d1",
        },
        meta: {},
      }),
    ],
    ["/api/datasources/uid/pg/resources/api/v1/labels", ok({ data: ["job"] })],
    [
      "/api/datasources/uid/pg",
      ok({ name: called, type: "prometheus", uid: "pg" }),
    ],
    [
      "/api/folders/f1",
      ok({
        parentUid: "f0",
        parents: [
          { title: "Top", uid: "t0" },
          { title: "Above", uid: "f0" },
        ],
        title: called,
        uid: "f1",
        version: 2,
      }),
    ],
    ["/api/folders/f2", ok({ title: called, uid: "f2", version: 1 })],
    ["/api/library-elements/l1", ok({ result: { name: called, uid: "l1" } })],
    [
      "/api/org/invites",
      ok([
        { code: "c0", email: "bo@example.com", role: "Admin" },
        { code: "c1", email: "ada@example.com", role: "Viewer" },
      ]),
    ],
    ["/api/org/preferences", ok({ theme: "light" })],
    ["/api/playlists/p1", ok({ name: called, uid: "p1" })],
    ["/api/v1/provisioning/alert-rules/r1", ok(rule)],
    [
      "/api/v1/provisioning/contact-points",
      ok([{ name: "Other", type: "slack", uid: "cp0" }, point]),
    ],
    [
      "/api/v1/provisioning/mute-timings/Out%20of%20hours",
      ok({
        name: "Out of hours",
        time_intervals: called === "Platform" ? [{ weekdays: ["sunday"] }] : [],
      }),
    ],
  ]);
  return (sent) => answers.get(sent.path) ?? gone;
};
