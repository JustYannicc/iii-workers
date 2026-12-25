// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of each, through connect's stand-in. A resource name's prefix
// (people/, contactGroups/, otherContacts/) is the template's; only the id after it is a value.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  copyOtherContact,
  deleteGroup,
  deletePeople,
  deletePerson,
  deletePhoto,
  exportPeople,
  getGroup,
  getGroups,
  getPeople,
  getPerson,
  mergePeople,
  modifyMembers,
  updateGroup,
  updatePeople,
  updatePerson,
  updatePhoto,
} from "../src/contracts.ts";
import { asking, once } from "./gate.ts";
import { account } from "./support.ts";

// Ids are letters, digits, _ and - (the contracts' patterns), so nothing in them needs encoding.
const PERSON = "people/cAb_1-x";
const OTHER = "people/c2";
const GROUP = "contactGroups/Fr_1-a";

// The field lists a read asks for, as they go out in the query.
const DETAIL =
  "personFields=names%2CemailAddresses%2CphoneNumbers%2Corganizations%2Cphotos%2Caddresses%2Cbirthdays%2Cbiographies%2Cnicknames%2Curls%2Crelations%2Cevents%2CuserDefined%2CimClients%2CsipAddresses%2Cmemberships%2Cmetadata";
const MERGE =
  "personFields=addresses%2CcalendarUrls%2CclientData%2CemailAddresses%2Cevents%2CexternalIds%2CimClients%2Cinterests%2Clocales%2Clocations%2Cmemberships%2CmiscKeywords%2Cnicknames%2Coccupations%2Corganizations%2CphoneNumbers%2Crelations%2CsipAddresses%2Curls%2CuserDefined%2Cbirthdays%2Cgenders%2Cnames%2Cbiographies%2Cmetadata";
const CALLED =
  "personFields=names%2CemailAddresses%2CphoneNumbers%2Corganizations";
const CONTACT = "sources=READ_SOURCE_TYPE_CONTACT";
const GROUP_FIELDS = "groupFields=groupType%2CmemberCount%2Cmetadata%2Cname";

/** A saved contact as Google answers a read of it, with its notes. */
const saved = (resourceName: string, notes: readonly string[] = []) => ({
  biographies: notes.map((value) => ({ value })),
  etag: `%${resourceName}`,
  metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
  names: [{ displayName: resourceName }],
  photos: [{ default: true, url: "https://example.com/default.png" }],
  resourceName,
});

const group = {
  etag: "g1",
  groupType: "USER_CONTACT_GROUP",
  name: "Friends",
  resourceName: GROUP,
};

/** Google: a read answers the contact or group, a change answers it changed. */
const google = (sent: Sent): Answer => {
  if (sent.path.startsWith("/v1/people:batchGet")) {
    const names = new URL(sent.path, "https://example.com").searchParams;
    const responses = names.getAll("resourceNames").map((resourceName) => ({
      person: saved(resourceName),
      requestedResourceName: resourceName,
    }));
    return { body: { responses }, status: 200 };
  }
  const person = /^\/v1\/people\/(?<id>[^:/]+)/u.exec(sent.path)?.groups?.id;
  if (sent.path.startsWith("/v1/contactGroups/")) {
    // Of all members Google may leave the count out: then each contact is asked.
    const counted = { ...group, memberCount: 1, memberResourceNames: [OTHER] };
    return {
      body: sent.query?.maxMembers === "25000" ? group : counted,
      status: 200,
    };
  }
  if (person !== undefined && sent.method === "GET") {
    // The second contact has a note the first lacks, so a merge has something to write.
    return {
      body: saved(
        `people/${person}`,
        person === "c2" ? ["Likes engines."] : []
      ),
      status: 200,
    };
  }
  if (sent.path.endsWith("Photo")) {
    return { body: { person: saved(PERSON) }, status: 200 };
  }
  return { body: saved(PERSON), status: 200 };
};

/** A case: what it is, the call, and the lines it sends, in order. */
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a saved contact",
    call(getPerson, { resource_name: PERSON }),
    [`GET /v1/people/cAb_1-x?${DETAIL}`],
  ],
  [
    "getting a directory person",
    call(getPerson, { resource_name: "people/1001" }),
    [`GET /v1/people/1001?${DETAIL}`],
  ],
  [
    "getting several people",
    call(getPeople, { resource_names: [PERSON, "people/1001"] }),
    [`GET /v1/people/cAb_1-x?${DETAIL}`, `GET /v1/people/1001?${DETAIL}`],
  ],
  [
    "exporting named contacts",
    call(exportPeople, { format: "vcard", resource_names: [PERSON, OTHER] }),
    [
      `GET /v1/people/cAb_1-x?${DETAIL}`,
      `GET /v1/people/c2?${DETAIL}`,
      "GET /v1/contactGroups?groupFields=name&pageSize=1000",
    ],
  ],
  [
    "updating a contact",
    call(updatePerson, { notes: "Q3 plan/draft", resource_name: PERSON }),
    [
      `GET /v1/people/cAb_1-x?${DETAIL}&${CONTACT}`,
      `PATCH /v1/people/cAb_1-x:updateContact?${DETAIL}&updatePersonFields=biographies`,
    ],
  ],
  [
    "updating several contacts",
    call(updatePeople, {
      contacts: [
        { notes: "a.b+c@example.com", resource_name: PERSON },
        { notes: "x", resource_name: OTHER },
      ],
    }),
    [
      `GET /v1/people/cAb_1-x?${DETAIL}&${CONTACT}`,
      `GET /v1/people/c2?${DETAIL}&${CONTACT}`,
      "POST /v1/people:batchUpdateContacts",
    ],
  ],
  [
    "deleting a contact",
    once(deletePerson, { name: PERSON, resource_name: PERSON }),
    [
      `GET /v1/people/cAb_1-x?${CALLED}`,
      "DELETE /v1/people/cAb_1-x:deleteContact",
    ],
  ],
  [
    "deleting several contacts",
    once(deletePeople, {
      contacts: [PERSON, OTHER].map((each) => ({
        known_by: null,
        name: each,
        resource_name: each,
      })),
    }),
    [
      `GET /v1/people:batchGet?resourceNames=people%2FcAb_1-x&resourceNames=people%2Fc2&${CALLED}`,
      "POST /v1/people:batchDeleteContacts",
    ],
  ],
  [
    "setting a contact's photo",
    call(updatePhoto, { photo: "iVBORw0K+/8=", resource_name: PERSON }),
    [
      `GET /v1/people/cAb_1-x?personFields=photos&${CONTACT}`,
      "PATCH /v1/people/cAb_1-x:updateContactPhoto",
    ],
  ],
  [
    "removing a contact's photo",
    once(deletePhoto, { name: PERSON, resource_name: PERSON }),
    [
      `GET /v1/people/cAb_1-x?${CALLED}`,
      `DELETE /v1/people/cAb_1-x:deleteContactPhoto?${DETAIL}`,
    ],
  ],
  [
    "merging contacts",
    once(mergePeople, {
      names: [PERSON, OTHER],
      resource_names: [PERSON, OTHER],
    }),
    [
      `GET /v1/people/cAb_1-x?${CALLED}`,
      `GET /v1/people/c2?${CALLED}`,
      `GET /v1/people/cAb_1-x?${MERGE}&${CONTACT}`,
      `GET /v1/people/c2?${MERGE}&${CONTACT}`,
      `PATCH /v1/people/cAb_1-x:updateContact?${DETAIL}&updatePersonFields=biographies%2Cnames`,
      "POST /v1/people:batchDeleteContacts",
    ],
  ],
  [
    "getting a group",
    call(getGroup, { resource_name: GROUP }),
    [`GET /v1/contactGroups/Fr_1-a?${GROUP_FIELDS}&maxMembers=100`],
  ],
  [
    "getting several groups",
    call(getGroups, {
      members_limit: 0,
      resource_names: [GROUP, "contactGroups/myContacts"],
    }),
    [
      `GET /v1/contactGroups/Fr_1-a?${GROUP_FIELDS}&maxMembers=0`,
      `GET /v1/contactGroups/myContacts?${GROUP_FIELDS}&maxMembers=0`,
    ],
  ],
  [
    "renaming a group",
    call(updateGroup, { name: "Q3 plan/draft", resource_name: GROUP }),
    [
      `GET /v1/contactGroups/Fr_1-a?${GROUP_FIELDS}&maxMembers=0`,
      "PUT /v1/contactGroups/Fr_1-a",
    ],
  ],
  [
    "deleting a group",
    once(deleteGroup, {
      member_count: 1,
      name: "Friends",
      resource_name: GROUP,
    }),
    [
      `GET /v1/contactGroups/Fr_1-a?${GROUP_FIELDS}&maxMembers=0`,
      "DELETE /v1/contactGroups/Fr_1-a?deleteContacts=false",
    ],
  ],
  [
    "deleting a group with its contacts",
    once(deleteGroup, {
      delete_contacts: true,
      member_count: 1,
      members: [OTHER],
      name: "Friends",
      resource_name: GROUP,
    }),
    [
      `GET /v1/contactGroups/Fr_1-a?${GROUP_FIELDS}&maxMembers=2`,
      "DELETE /v1/contactGroups/Fr_1-a?deleteContacts=true",
    ],
  ],
  [
    "changing a group's members",
    call(modifyMembers, { add: [PERSON], group: GROUP, remove: [OTHER] }),
    [
      `GET /v1/contactGroups/Fr_1-a?${GROUP_FIELDS}&maxMembers=25000`,
      `GET /v1/people/cAb_1-x?personFields=memberships&${CONTACT}`,
      `GET /v1/people/c2?personFields=memberships&${CONTACT}`,
      "POST /v1/contactGroups/Fr_1-a/members:modify",
    ],
  ],
  [
    "saving an other contact",
    call(copyOtherContact, { resource_name: "otherContacts/c4_2-Z" }),
    ["POST /v1/otherContacts/c4_2-Z:copyOtherContactToMyContactsGroup"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = asking(google, [
      account("work", ["google-contacts", "google-contacts-directory"]),
    ]);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
