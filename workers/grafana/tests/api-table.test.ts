// The writes grafana::api::send takes, one by one: what the person reads shows every field and what
// each id stands for, the call goes where Grafana documents it, and nothing goes out when an id
// stands for something else.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { Schema } from "effect";
import { test } from "vitest";

import { plain, TABLE } from "../src/api-table.ts";
import type { Entry } from "../src/api-table.ts";
import { apiSend, describeApiSend } from "../src/contracts.ts";
import { callOf } from "./calls.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import { ok } from "./harness.ts";
import { world } from "./there.ts";

type Call = typeof apiSend.input.Type;

const isTexts = Schema.is(Schema.Array(Schema.String));
/** How a line writes what a field holds. */
const shownOf = (value: typeof Schema.Json.Type): readonly string[] => {
  if (value === 1000) {
    return ["1970-01-01T00:00:01.000Z"];
  }
  if (isTexts(value)) {
    return value;
  }
  // The one list of anything else: a mute timing's intervals, said in words.
  if (Array.isArray(value)) {
    return ["saturday UTC"];
  }
  return [plain(value)];
};

/** What falls out of each list of there.ts when the fullest call takes its place. */
const GONE = new Map([
  ["its addresses", 'NO LONGER "bo@example.com"'],
  ["its tags", 'NO LONGER "old"'],
  ["its time intervals", "NO LONGER sunday UTC"],
]);

const changing = async (entry: Entry, call: Call, called?: string) => {
  const there = world(called);
  return await allowed(apiSend, call, (sent) =>
    sent.method === "GET" ? there(sent) : ok({ done: entry.path })
  );
};

for (const entry of TABLE) {
  const name = `${entry.method} ${entry.path}`;
  const call = callOf(entry);

  test(`${name}: the person reads every field, what each id stands for, and what follows`, async () => {
    const line = await lineOf(describeApiSend, call);
    assert.doesNotMatch(line, /refused/u, line);
    assert.ok(
      [entry.effect, entry.brief ?? entry.effect].some((said) =>
        line.includes(said)
      ),
      line
    );
    for (const [field, value] of Object.entries(call.fields ?? {})) {
      for (const one of shownOf(value)) {
        assert.ok(line.includes(one), `${field} is not in: ${line}`);
      }
    }
    for (const [thing, called] of Object.entries(call.now ?? {})) {
      // Of a list whose place a field's takes, what falls out.
      const said = GONE.get(thing) ?? `"${called}"`;
      assert.ok(line.includes(said), `${thing} is not in: ${line}`);
    }
  });

  test(`${name}: goes out once approved, after what it names was read`, async () => {
    const ran = await changing(entry, call);
    assert.equal(ran.failure, undefined, ran.said);
    assert.deepEqual(ran.changes.map(wentTo), [`${entry.method} ${call.path}`]);
    // Each thing is read once: what is compared is what the change is laid over.
    const reads = ran.paths.slice(0, -1);
    assert.equal(new Set(reads).size, reads.length);
    assert.ok(entry.named.length === 0 || reads.length > 0);
    // What a list answers beside the one thing is not handed back.
    assert.doesNotMatch(JSON.stringify(ran.answer), /cp0/u);
  });

  test(`${name}: refuses a field it does not take, and one it needs left out`, async () => {
    const other = await lineOf(describeApiSend, {
      ...call,
      fields: { ...call.fields, password: "x" },
    });
    assert.match(other, /^This will be refused: it takes no field password/u);
    const without = await linesOf(
      describeApiSend,
      entry.required.map((field) => {
        const { [field]: _left, ...rest } = call.fields ?? {};
        return { ...call, fields: rest };
      })
    );
    for (const line of without) {
      assert.match(line, /^This will be refused: it needs the field/u);
    }
  });

  if (entry.named.length > 0) {
    test(`${name}: changes nothing when an id stands for something else`, async () => {
      const ran = await changing(entry, call, "Payments");
      assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
    });
  }
}

const entryAt = (method: Entry["method"], path: string) => {
  const entry = TABLE.find((one) => one.method === method && one.path === path);
  assert.ok(entry !== undefined);
  return entry;
};

test("a rule is paused with the rest of it as it was, and a contact point mails its addresses", async () => {
  const rule = entryAt("PUT", "/api/v1/provisioning/alert-rules/{uid}");
  const paused = await changing(rule, callOf(rule));
  assert.deepEqual(paused.changes[0]?.body, {
    isPaused: true,
    labels: {},
    title: "Platform",
    uid: "r1",
  });
  const point = entryAt("PUT", "/api/v1/provisioning/contact-points/{uid}");
  const changed = await changing(point, {
    ...callOf(point),
    fields: { addresses: ["di@example.com", "cy@example.com"] },
  });
  // What the call does not name stays as it was.
  assert.deepEqual(changed.changes[0]?.body, {
    disableResolveMessage: false,
    name: "Platform",
    settings: {
      addresses: "di@example.com;cy@example.com",
      message: "Look at {{ .CommonLabels }}",
    },
    type: "email",
    uid: "cp1",
  });
});

const ONE_MOMENT = { time: 1_796_720_400_000, timeEnd: 1_796_720_400_000 };

test("fields are told in the table's order, whatever the caller's", async () => {
  const entry = entryAt("PATCH", "/api/annotations/{annotation_id}");
  const call = { ...callOf(entry), now: { annotation: "Platform" } };
  const [one = "", other] = await linesOf(describeApiSend, [
    { ...call, fields: { text: "v2", ...ONE_MOMENT } },
    { ...call, fields: { ...ONE_MOMENT, text: "v2" } },
  ]);
  assert.match(one, /text "v2".*time/u);
  assert.equal(one, other);
});

test("a contact point is handed back without its secrets, and nothing it had is lost", async () => {
  const entry = entryAt("PUT", "/api/v1/provisioning/contact-points/{uid}");
  const kept = {
    name: "Platform",
    settings: {
      addresses: "bo@example.com",
      url: "https://chat.example.com/hook/k1",
    },
    type: "email",
    uid: "cp1",
  };
  const ran = await allowed(apiSend, callOf(entry), (sent) =>
    ok(sent.method === "GET" ? [kept] : { message: "saved" })
  );
  assert.equal(ran.failure, undefined, ran.said);
  assert.match(JSON.stringify(ran.changes[0]?.body), /hook\/k1/u);
  assert.deepEqual(ran.answer, {
    before: { ...kept, settings: { ...kept.settings, url: null } },
    body: { message: "saved" },
  });
});

test("a contact point or a mute timing is not renamed: another's name would move or hit another", async () => {
  const lines = await Promise.all(
    [
      entryAt("PUT", "/api/v1/provisioning/contact-points/{uid}"),
      entryAt("PUT", "/api/v1/provisioning/mute-timings/{name}"),
    ].map(async (entry) => {
      const call = callOf(entry);
      return await lineOf(describeApiSend, {
        ...call,
        fields: { ...call.fields, name: "Other" },
      });
    })
  );
  for (const line of lines) {
    assert.match(line, /^This will be refused: it takes no field name/u);
  }
});

test("a mute timing Grafana found by something else than its name is left alone", async () => {
  const entry = entryAt("PUT", "/api/v1/provisioning/mute-timings/{name}");
  const ran = await allowed(apiSend, callOf(entry), () =>
    ok({ name: "Weekends", time_intervals: [] })
  );
  assert.deepEqual([ran.failure, ran.changes], ["reads_otherwise", []]);
  const replaced = await changing(entry, callOf(entry));
  assert.deepEqual(replaced.changes[0]?.body, {
    name: "Out of hours",
    time_intervals: [{ weekdays: ["saturday"] }],
  });
});

test("a write that is not in the list, or not in its one form, is refused before anything is sent", async () => {
  const calls: readonly Call[] = [
    { fields: {}, method: "POST", path: "/api/dashboards/db" },
    { method: "DELETE", path: "/api/folders/f1" },
    { method: "PUT", path: "/api/v1/provisioning/policies" },
    { method: "POST", path: "/api/dashboards/uid/d1/public-dashboards" },
    { method: "POST", path: "/api/dashboards/uid/d1/permissions" },
    { method: "POST", path: "/api/datasources" },
    { method: "POST", path: "/api/serviceaccounts/7/tokens" },
    { method: "POST", path: "/api/org/invites" },
    { method: "POST", path: "/api/ds/query" },
    { method: "DELETE", path: "/api/alertmanager/grafana/api/v2/silence/s2" },
    { method: "DELETE", path: "/api/v1/provisioning/mute-timings/a%2" },
    { method: "DELETE", path: "/api/v1/provisioning/mute-timings/%61" },
    { method: "DELETE", path: "/api/playlists/p1/" },
  ];
  const lines = await linesOf(describeApiSend, calls);
  for (const [at, line] of lines.entries()) {
    assert.match(
      line,
      /^This will be refused: (?:this write is not one|use grafana::)/u,
      calls[at]?.path
    );
  }
});

test("whom a contact point mails is said with what is odd about their address", async () => {
  for (const method of ["POST", "PUT"]) {
    const entry = TABLE.find(
      (each) =>
        each.method === method &&
        each.path.startsWith("/api/v1/provisioning/contact-points")
    );
    assert.ok(entry, method);
    // oxlint-disable-next-line no-await-in-loop -- one after the other.
    const line = await lineOf(describeApiSend, {
      ...callOf(entry),
      fields: { ...callOf(entry).fields, addresses: ["di@ex\u0430mple.com"] },
    });
    assert.match(line, /"di@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u);
  }
});
