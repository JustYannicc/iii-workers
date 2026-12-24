// A fake of the Meet REST API v2 for the stand-in (packages/google-suite/live/stand-in.ts): in
// memory, per account, in the shapes Google documents. Each account starts with one ended
// conference in one space, with a participant, a recording, a transcript and a smart note; spaces
// and members made through the worker are kept until the stand-in stops. Made-up data only.
import { Predicate } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";

type Json = Record<string, unknown>;

const json = (value: unknown): Json => (Predicate.isObject(value) ? value : {});

interface State {
  spaces: Map<string, Json>;
  members: Map<string, Map<string, Json>>;
  next: number;
}

const states = new Map<string, State>();

const seeded = (account: string): State => {
  const space = `space-${account}`;
  return {
    members: new Map([[space, new Map<string, Json>()]]),
    next: 1,
    spaces: new Map([
      [
        space,
        {
          config: { accessType: "TRUSTED", entryPointAccess: "ALL" },
          meetingCode: `${account.slice(0, 3)}-abcd-xyz`,
          meetingUri: `https://meet.google.com/${account.slice(0, 3)}-abcd-xyz`,
          name: `spaces/${space}`,
          phoneAccess: [
            {
              languageCode: "en-US",
              phoneNumber: "+12025550123",
              pin: "123456789",
              regionCode: "US",
            },
          ],
        },
      ],
    ]),
  };
};

const stateOf = (account: string) => {
  const state = states.get(account) ?? seeded(account);
  states.set(account, state);
  return state;
};

const ok = (body: unknown) => ({ body, status: 200 });
const missing = (what: string) => ({
  body: {
    error: { code: 404, message: `${what} not found.`, status: "NOT_FOUND" },
  },
  status: 404,
});

const conference = (account: string) => `conf-${account}`;
const record = (account: string) => ({
  endTime: "2026-12-07T10:30:00Z",
  expireTime: "2027-01-06T10:30:00Z",
  name: `conferenceRecords/${conference(account)}`,
  space: `spaces/space-${account}`,
  startTime: "2026-12-07T10:00:00Z",
});
const artifacts = (account: string) => {
  const base = `conferenceRecords/${conference(account)}`;
  const doc = (kind: string) => ({
    docsDestination: {
      document: `doc-${kind}-${account}`,
      exportUri: `https://docs.google.com/document/d/doc-${kind}-${account}/view`,
    },
    endTime: "2026-12-07T10:30:00Z",
    startTime: "2026-12-07T10:00:00Z",
    state: "FILE_GENERATED",
  });
  return {
    entries: [
      {
        endTime: "2026-12-07T10:00:04Z",
        languageCode: "en-US",
        name: `${base}/transcripts/t1/entries/e1`,
        participant: `${base}/participants/p1`,
        startTime: "2026-12-07T10:00:00Z",
        text: "Shall we start with the plants?",
      },
      {
        endTime: "2026-12-07T10:00:09Z",
        languageCode: "en-US",
        name: `${base}/transcripts/t1/entries/e2`,
        participant: `${base}/participants/p1`,
        startTime: "2026-12-07T10:00:05Z",
        text: "Yes, they need water every second day.",
      },
    ],
    participants: [
      {
        earliestStartTime: "2026-12-07T10:00:00Z",
        latestEndTime: "2026-12-07T10:30:00Z",
        name: `${base}/participants/p1`,
        signedinUser: { displayName: "Ada Example", user: "users/1001" },
      },
    ],
    recordings: [
      {
        driveDestination: {
          exportUri: `https://drive.google.com/file/d/rec-${account}/view`,
          file: `rec-${account}`,
        },
        endTime: "2026-12-07T10:30:00Z",
        name: `${base}/recordings/r1`,
        startTime: "2026-12-07T10:00:00Z",
        state: "FILE_GENERATED",
      },
    ],
    sessions: [
      {
        endTime: "2026-12-07T10:30:00Z",
        name: `${base}/participants/p1/participantSessions/ps1`,
        startTime: "2026-12-07T10:00:00Z",
      },
    ],
    smartNotes: [{ ...doc("notes"), name: `${base}/smartNotes/n1` }],
    transcripts: [{ ...doc("transcript"), name: `${base}/transcripts/t1` }],
  };
};

const byName = (items: readonly Json[], name: string) =>
  items.find((item) => item.name === name);

// Sets each dotted field of the mask from the body, as Google applies an update mask.
const masked = (target: Json, body: Json, mask: string | undefined) => {
  for (const path of (mask ?? "").split(",").filter((each) => each !== "")) {
    const parts = path.split(".");
    let from: unknown = body;
    let to: Json = target;
    for (const [index, part] of parts.entries()) {
      from = json(from)[part];
      if (index === parts.length - 1) {
        to[part] = from;
      } else {
        const below = json(to[part]);
        to[part] = below;
        to = below;
      }
    }
  }
};

const conferenceAnswer = (account: string, path: string) => {
  if (path === "/v2/conferenceRecords") {
    return ok({ conferenceRecords: [record(account)] });
  }
  const name = path.replace(/^\/v2\//u, "");
  if (name === record(account).name) {
    return ok(record(account));
  }
  const all = artifacts(account);
  const lists: [RegExp, string, Json[]][] = [
    [/\/participants$/u, "participants", all.participants],
    [/\/participantSessions$/u, "participantSessions", all.sessions],
    [/\/recordings$/u, "recordings", all.recordings],
    [/\/transcripts$/u, "transcripts", all.transcripts],
    [/\/entries$/u, "transcriptEntries", all.entries],
    [/\/smartNotes$/u, "smartNotes", all.smartNotes],
  ];
  for (const [pattern, key, items] of lists) {
    if (pattern.test(name) && name.startsWith(record(account).name)) {
      return ok({ [key]: items });
    }
  }
  const found = byName(Object.values(all).flat(), name);
  return found === undefined ? missing(name) : ok(found);
};

const memberAnswer = (
  state: State,
  id: string,
  members: Map<string, Json>,
  method: string,
  path: string,
  body: Json,
  query: Readonly<Record<string, string>>,
  memberId: string | undefined,
  rest: string
) => {
  if (rest.endsWith(":batchUpdate")) {
    const requests = Array.isArray(body.requests) ? body.requests : [];
    return ok({
      members: requests.map((request: unknown) => {
        const member = json(json(request).member);
        const key = String(member.name).split("/").at(-1) ?? "";
        const kept = members.get(key) ?? { name: member.name };
        kept.role = member.role;
        members.set(key, kept);
        return kept;
      }),
    });
  }
  if (memberId === undefined) {
    if (method === "POST") {
      const key = `m${state.next}`;
      state.next += 1;
      const member = {
        email: body.email,
        name: `spaces/${id}/members/${key}`,
        role: body.role ?? "ROLE_UNSPECIFIED",
      };
      members.set(key, member);
      return ok(member);
    }
    return ok({ members: [...members.values()] });
  }
  const member = members.get(memberId);
  if (member === undefined) {
    return missing(path);
  }
  if (method === "DELETE") {
    members.delete(memberId);
    return ok({});
  }
  if (method === "PATCH") {
    masked(member, body, query.updateMask);
  }
  return ok(member);
};

const spaceAnswer = (
  state: State,
  method: string,
  path: string,
  body: Json,
  query: Readonly<Record<string, string>>
) => {
  if (method === "POST" && path === "/v2/spaces") {
    const id = `made-${state.next}`;
    // Letters only, as Google's codes are.
    const code = `mad-${String.fromCodePoint(96 + state.next).repeat(4)}-xyz`;
    state.next += 1;
    const space = {
      config: body.config ?? {},
      meetingCode: code,
      meetingUri: `https://meet.google.com/${code}`,
      name: `spaces/${id}`,
    };
    state.spaces.set(id, space);
    state.members.set(id, new Map());
    return ok(space);
  }
  const match =
    /^\/v2\/spaces\/(?<space>[^/:]+)(?<rest>:endActiveConference|\/members(?::batchUpdate)?(?:\/(?<member>[^/]+))?)?$/u.exec(
      path
    );
  const id = match?.groups?.space ?? "";
  const space =
    state.spaces.get(id) ??
    [...state.spaces.values()].find((each) => each.meetingCode === id);
  if (match === null || space === undefined) {
    return missing(path);
  }
  const rest = match.groups?.rest;
  const members = state.members.get(id) ?? new Map<string, Json>();
  if (rest === undefined) {
    if (method === "PATCH") {
      masked(space, body, query.updateMask);
    }
    return ok(space);
  }
  if (rest === ":endActiveConference") {
    delete space.activeConference;
    return ok({});
  }
  return memberAnswer(
    state,
    id,
    members,
    method,
    path,
    body,
    query,
    match.groups?.member,
    rest
  );
};

const fake: Fake = {
  answer: ({ account, body, method, path, query }) => {
    if (path.startsWith("/v2/conferenceRecords")) {
      return method === "GET" ? conferenceAnswer(account, path) : undefined;
    }
    return path.startsWith("/v2/spaces")
      ? spaceAnswer(stateOf(account), method, path, json(body), query ?? {})
      : undefined;
  },
  service: "google-meet",
};

export default fake;
