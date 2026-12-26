// Export and import: the contacts read through the API and written as a file, and a file's
// contacts created through the API under a label of their own, as Google Contacts' Import does.
import { DateTime, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { bodyOf } from "./body.ts";
import { exportPeople, importPeople } from "./contracts/files.ts";
import type { ContactFields } from "./contracts/person.ts";
import { ContactName } from "./contracts/shared.ts";
import {
  exportPeople as writeFile,
  importPeople as readFile,
} from "./formats.ts";
import { readEveryone, readPerson } from "./people.ts";
import { DETAIL_FIELDS, detailsOf, Text } from "./person.ts";
import { service } from "./service.ts";
import { takesAll } from "./takes.ts";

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
    // One answer reaches whoever called, an agent's turn included: a part of the address book,
    // not all of it, unless the caller asks for more.
    const read =
      input.resource_names === undefined
        ? yield* readEveryone(
            input.account,
            input.most_contacts ?? 1000,
            DETAIL_FIELDS,
            input.page_token
          )
        : {
            complete: true,
            next: null,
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
      next_page_token: read.next,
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
          Schema.Struct({ resourceName: ContactName })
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

/** Google keeps at most this many contacts in one account. */
const MOST_CONTACTS = 25_000;

/** The label an import goes under: one with that name already, or a new one. */
const labelFor = (account: string | undefined, name: string) =>
  Effect.gen(function* label() {
    const existing = yield* labelNames(account);
    const found = [...existing].find(([, shown]) => shown === name)?.[0];
    if (found !== undefined) {
      return found;
    }
    const created = yield* service
      .send({
        account,
        body: { contactGroup: { name } },
        method: "POST",
        path: "/v1/contactGroups",
      })
      .pipe(service.as(Schema.Struct({ resourceName: Schema.String })));
    return created.resourceName;
  });

export const importPeopleLive = implement(importPeople, (input) =>
  Effect.gen(function* importFile() {
    yield* takesAll(importPeople, input);
    const log = yield* EvlogLogger;
    const { contacts, skipped } = readFile(input.text, input.format);
    const start = input.start_at ?? 0;
    const wanted = contacts.slice(start, start + MOST_CONTACTS);
    log.set({
      import: { contacts: contacts.length, skipped: skipped.length, start },
    });
    if (wanted.length === 0) {
      return { created: [], label: null, skipped, stopped: null };
    }
    const today = DateTime.formatIsoDate(yield* DateTime.now);
    const label = yield* labelFor(
      input.account,
      input.label_name ?? `Imported on ${today}`
    );
    const labelled = wanted.map((each): ContactFields => ({
      ...each,
      labels: ["contactGroups/myContacts", label],
    }));
    const created: string[] = [];
    let stopped: { at: number; reason: string } | null = null;
    // One batch after another, as Google asks for changes to one person; the first refusal stops
    // the import and says where, so a second call goes on from there without repeats.
    for (const [index, batch] of batches(labelled).entries()) {
      const first = start + index * BATCH;
      const taken = yield* Effect.result(
        service.send({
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
      );
      if (taken._tag === "Failure") {
        stopped = { at: first, reason: taken.failure.message };
        break;
      }
      // Google has made the batch by now, so a next call goes on after it, whatever its answer reads.
      const answer = yield* Effect.result(
        Effect.succeed(taken.success).pipe(service.as(Created))
      );
      if (answer._tag === "Failure") {
        stopped = {
          at: first + batch.length,
          reason: `Google took the contacts from ${first} to ${first + batch.length - 1}, and what it answered about them could not be read, so they are missing in created: look for them under the label before importing them again.`,
        };
        break;
      }
      created.push(
        ...(answer.success.createdPeople ?? []).flatMap((each) =>
          each.person === undefined ? [] : [each.person.resourceName]
        )
      );
    }
    if (stopped === null && start + wanted.length < contacts.length) {
      stopped = {
        at: start + wanted.length,
        reason: `Google keeps at most ${MOST_CONTACTS} contacts in an account.`,
      };
    }
    log.set({
      import: { created: created.length, label, stopped: stopped?.at ?? null },
    });
    return { created, label, skipped, stopped };
  })
);
