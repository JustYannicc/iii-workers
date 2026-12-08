// The functions on a test worker, with connect standing in and a fake Service Management behind
// it: what they send, what they make of the answers, and what their wide events hold. No engine,
// no connect, no Atlassian.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";

import {
  answerApproval,
  createComment,
  createRequest,
  getRequest,
  listApprovals,
  listComments,
  listRequestFields,
  listRequests,
  listRequestTypes,
  listServiceDesks,
  listSites,
  listTransitions,
  ServiceRefused,
  transitionRequest,
} from "../src/contracts.ts";
import { ok, worker } from "./worker.ts";

await test("service desks, request types and their fields, under the Jira site's servicedeskapi", async () => {
  const { run, sent } = worker();
  assert.equal(ok(await run(call(listSites, {}))).sites[0]?.id, "cloud-1");
  assert.deepEqual(ok(await run(call(listServiceDesks, {}))), {
    next_start: null,
    service_desks: [
      { id: "1", project_key: "HELP", project_name: "Help desk" },
    ],
  });
  assert.equal(
    sent.at(-1)?.path,
    "/ex/jira/cloud-1/rest/servicedeskapi/servicedesk"
  );
  const types = ok(
    await run(
      call(listRequestTypes, { query: "problem", service_desk_id: "1" })
    )
  );
  assert.deepEqual(types.request_types, [
    { description: "Something is broken.", id: "11", name: "Report a problem" },
  ]);
  const fields = ok(
    await run(
      call(listRequestFields, { request_type_id: "11", service_desk_id: "1" })
    )
  );
  assert.deepEqual(fields.fields[1], {
    id: "priority",
    name: "Priority",
    required: false,
    type: "priority",
    valid_values: [{ label: "High", value: "2" }],
  });
  assert.equal(fields.fields[2]?.type, "array of string");
});

await test("a request is raised with its fields and read back with what was asked", async () => {
  const { run, sent } = worker();
  const raised = ok(
    await run(
      call(createRequest, {
        description: "It is blinking.",
        fields: { priority: { id: "2" } },
        on_behalf_of: "557058:customer-1",
        request_type_id: "11",
        service_desk_id: "1",
        summary: "Screen broken",
      })
    )
  );
  assert.deepEqual(sent.at(-1)?.body, {
    raiseOnBehalfOf: "557058:customer-1",
    requestFieldValues: {
      description: "It is blinking.",
      priority: { id: "2" },
      summary: "Screen broken",
    },
    requestTypeId: "11",
    serviceDeskId: "1",
  });
  assert.equal(raised.key, "HELP-2");
  const read = ok(await run(call(getRequest, { key: "HELP-2" })));
  assert.deepEqual(
    read.fields
      .map((field) => [field.id, field.value])
      .toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    [
      ["description", "It is blinking."],
      ["priority", '{"id":"2"}'],
      ["summary", "Screen broken"],
    ]
  );
  assert.equal(read.status, "Waiting for support");
  assert.equal(read.reporter?.name, "Ada Example");
});

await test("requests are listed with their status, and the next page says where to go on", async () => {
  const { run, sent } = worker();
  ok(
    await run(
      call(createRequest, {
        request_type_id: "12",
        service_desk_id: "1",
        summary: "Two",
      })
    )
  );
  const first = ok(
    await run(call(listRequests, { limit: 1, ownership: "OWNED_REQUESTS" }))
  );
  assert.equal(first.requests.length, 1);
  assert.equal(first.next_start, 1);
  assert.deepEqual(sent.at(-1)?.query, {
    limit: "1",
    requestOwnership: "OWNED_REQUESTS",
  });
  const second = ok(await run(call(listRequests, { limit: 1, start: 1 })));
  assert.equal(second.next_start, null);
});

await test("a public reply and an internal note, and public_only leaves the note out", async () => {
  const { run } = worker();
  ok(await run(call(createComment, { key: "HELP-1", text: "We are on it." })));
  const note = ok(
    await run(
      call(createComment, {
        key: "HELP-1",
        public: false,
        text: "Call facilities.",
      })
    )
  );
  assert.equal(note.public, false);
  const all = ok(await run(call(listComments, { key: "HELP-1" })));
  assert.equal(all.comments.length, 2);
  const shown = ok(
    await run(call(listComments, { key: "HELP-1", public_only: true }))
  );
  assert.deepEqual(
    shown.comments.map((comment) => comment.text),
    ["We are on it."]
  );
});

await test("a request is resolved by its transition, with a comment", async () => {
  const { run, fake } = worker();
  const offered = ok(await run(call(listTransitions, { key: "HELP-1" })));
  assert.deepEqual(offered.transitions, [
    { id: "761", name: "Resolve this issue" },
  ]);
  ok(
    await run(
      call(transitionRequest, {
        comment: "Fixed.",
        key: "HELP-1",
        transition_id: "761",
      })
    )
  );
  assert.equal(fake.requests.get("HELP-1")?.status, "Resolved");
  assert.equal(fake.requests.get("HELP-1")?.comments[0]?.body, "Fixed.");
  const wrong = await run(
    call(transitionRequest, { key: "HELP-1", transition_id: "999" })
  );
  assert.ok(
    wrong._tag === "Failure" && wrong.failure instanceof ServiceRefused
  );
});

await test("an approval is listed and answered once", async () => {
  const { run } = worker();
  assert.deepEqual(ok(await run(call(listApprovals, { key: "HELP-1" }))), {
    approvals: [
      {
        can_answer: true,
        decision: "pending",
        id: "3",
        name: "Manager approval",
      },
    ],
  });
  assert.deepEqual(
    ok(
      await run(
        call(answerApproval, {
          approval_id: "3",
          decision: "approve",
          key: "HELP-1",
        })
      )
    ),
    {
      can_answer: false,
      decision: "approved",
      id: "3",
      name: "Manager approval",
    }
  );
  const again = await run(
    call(answerApproval, {
      approval_id: "3",
      decision: "decline",
      key: "HELP-1",
    })
  );
  assert.ok(
    again._tag === "Failure" && again.failure instanceof ServiceRefused
  );
});

await test("an API token account reads by site name and never asks for a site list", async () => {
  const { run, sent, looked } = worker({ token: true });
  ok(await run(call(getRequest, { key: "HELP-1", site: "example" })));
  assert.deepEqual(looked, ["example.atlassian.net"]);
  assert.ok(
    sent.every((each) => each.path !== "/oauth/token/accessible-resources")
  );
});

await test("wide events carry keys and the site, never a request's or a comment's text", async () => {
  const { run, events } = worker();
  ok(
    await run(
      call(createRequest, {
        description: "Secret detail",
        request_type_id: "11",
        service_desk_id: "1",
        summary: "Private summary",
      })
    )
  );
  ok(await run(call(createComment, { key: "HELP-1", text: "Hidden words" })));
  const ours = () =>
    events.filter((event) =>
      String(event.action).startsWith("jira-service-management::")
    );
  await Effect.runPromise(
    waitFor("two wide events of the worker", () => ours().length === 2, {
      seen: () => events.map((event) => event.action),
    })
  );
  const written = JSON.stringify(ours());
  for (const words of ["Secret detail", "Private summary", "Hidden words"]) {
    assert.ok(!written.includes(words), `${words} is on a wide event`);
  }
  assert.match(written, /"request":"HELP-2"/u);
});

await test("a request list passes every filter under Service Management's own names", async () => {
  const { run, sent } = worker();
  ok(
    await run(
      call(listRequests, {
        approval_status: "MY_PENDING_APPROVAL",
        ownership: "APPROVER",
        query: "print*",
        service_desk_id: "1",
        status: "OPEN_REQUESTS",
      })
    )
  );
  assert.deepEqual(sent.at(-1)?.query, {
    approvalStatus: "MY_PENDING_APPROVAL",
    limit: "25",
    requestOwnership: "APPROVER",
    requestStatus: "OPEN_REQUESTS",
    searchTerm: "print*",
    serviceDeskId: "1",
  });
});
