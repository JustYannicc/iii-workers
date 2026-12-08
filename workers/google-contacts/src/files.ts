// Export and import: the contacts read through the API and written as a file, and a file's
// contacts created through the API under a label of their own, as Google Contacts' Import does.
import { DateTime, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { bodyOf } from "./body.ts";
import { exportPeople, importPeople } from "./contracts/files.ts";
import type { ContactFields } from "./contracts/person.ts";
import {
  exportPeople as writeFile,
  importPeople as readFile,
} from "./formats.ts";
import { readEveryone, readPerson } from "./people.ts";
import { DETAIL_FIELDS, detailsOf, Text } from "./person.ts";
import { service } from "./service.ts";

// https://developers.google.com/people/api/rest/v1/contactGroups/list#response-body
const Groups = Schema.Struct({
  contactGroups: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        formattedName: Text,
        name: Text,
        resourceName: Schema.String,
      })
    )
  ),
});

/** Each label's resource name and the name people see, for the file's label column. */
const labelNames = (account: string | undefined) =>
  service
    .send({
      account,
      method: "GET",
      path: "/v1/contactGroups",
      query: { groupFields: "name", pageSize: 1000 },
    })
    .pipe(
      service.as(Groups),
      Effect.map(
        (answer) =>
          new Map(
            (answer.contactGroups ?? []).map((each) => [
              each.resourceName,
              each.formattedName ?? each.name ?? each.resourceName,
            ])
          )
      )
    );

const FILES = {
  google_csv: { content_type: "text/csv", file_name: "contacts.csv" },
  outlook_csv: { content_type: "text/csv", file_name: "contacts.csv" },
  vcard: { content_type: "text/vcard", file_name: "contacts.vcf" },
} as const;

export const exportPeopleLive = implement(exportPeople, (input) =>
  Effect.gen(function* exportFile() {
    const log = yield* EvlogLogger;
    const read =
      input.resource_names === undefined
        ? yield* readEveryone(
            input.account,
            input.most_contacts ?? 10_000,
            DETAIL_FIELDS
          )
        : {
            complete: true,
            people: yield* Effect.forEach(
              input.resource_names,
              (name) => readPerson(input.account, name),
              { concurrency: 8 }
            ),
          };
    const people = read.people
      .map(detailsOf)
      .filter(
        (each) => input.label === undefined || each.labels.includes(input.label)
      );
    const names = yield* labelNames(input.account);
    const text = writeFile(people, input.format, names);
    log.set({
      export: { count: people.length, format: input.format, size: text.length },
    });
    return {
      complete: read.complete,
      count: people.length,
      text,
      ...FILES[input.format],
    };
  })
);

// https://developers.google.com/people/api/rest/v1/people/batchCreateContacts#response-body
const Created = Schema.Struct({
  createdPeople: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        person: Schema.optionalKey(
          Schema.Struct({ resourceName: Schema.String })
        ),
      })
    )
  ),
});

/** Google takes at most 200 contacts in one create. */
const BATCH = 200;

const batches = <A>(items: readonly A[]) =>
  Array.from({ length: Math.ceil(items.length / BATCH) }, (_, index) =>
    items.slice(index * BATCH, (index + 1) * BATCH)
  );

export const importPeopleLive = implement(importPeople, (input) =>
  Effect.gen(function* importFile() {
    const log = yield* EvlogLogger;
    const { contacts, skipped } = readFile(input.text, input.format);
    log.set({ import: { contacts: contacts.length, skipped: skipped.length } });
    if (contacts.length === 0) {
      return { created: [], label: null, skipped };
    }
    const today = DateTime.formatIsoDate(yield* DateTime.now);
    const label = yield* service
      .send({
        account: input.account,
        body: {
          contactGroup: { name: input.label_name ?? `Imported on ${today}` },
        },
        method: "POST",
        path: "/v1/contactGroups",
      })
      .pipe(service.as(Schema.Struct({ resourceName: Schema.String })));
    const labelled = contacts.map((each): ContactFields => ({
      ...each,
      labels: ["contactGroups/myContacts", label.resourceName],
    }));
    // One batch after another: Google asks that changes for one person not run at once.
    const answers = yield* Effect.forEach(
      batches(labelled),
      (batch) =>
        service
          .send({
            account: input.account,
            body: {
              contacts: batch.map((each) => ({
                contactPerson: bodyOf(each).body,
              })),
              readMask: "names",
            },
            method: "POST",
            path: "/v1/people:batchCreateContacts",
          })
          .pipe(service.as(Created)),
      { concurrency: 1 }
    );
    const created = answers.flatMap((answer) =>
      (answer.createdPeople ?? []).flatMap((each) =>
        each.person === undefined ? [] : [each.person.resourceName]
      )
    );
    log.set({ import: { created: created.length, label: label.resourceName } });
    return { created, label: label.resourceName, skipped };
  })
);
