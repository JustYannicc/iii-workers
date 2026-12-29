// A new form is its owner's alone before anything of theirs is in it. An organisation can have new
// files start open to others, so who can open the empty form is looked at first, and a private copy
// takes its place where somebody else can. A call that ends without a form takes the title out of
// what it made, moves that to the bin, and says of each form what became of it.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import type { updateFile } from "google-drive/contracts";
import { copyFile } from "google-drive/contracts";
import { test } from "vitest";

import { blankForm, formsOf } from "../live/store.ts";
import type { PublishSettings } from "../live/store.ts";
import {
  AsksFirst,
  createForm,
  NotCreated,
  setPublishSettings,
} from "../src/contracts.ts";
import { OWNER, permission, runs, SIGNED_OUT, SILENT } from "./approvals.ts";
import type { There } from "./approvals.ts";
import { google } from "./harness.ts";

const PARTY = { document_title: "Party (2026)", title: "Summer party" };
const UNTITLED = "Untitled form";
const others = (...more: readonly (typeof OWNER)[number][]) => [
  ...OWNER,
  ...more,
];
const EVERYONE = others(
  permission("domain", { domain: "example.com", view: null })
);
const AUDIENCE = others(
  permission("domain", {
    domain: "03x8tuzt.audience.googledomains.com",
    view: null,
  })
);
const LINK = others(permission("anyone", { view: null }));

/** Who can open a file at one look: all of it, in pages, or no answer. */
type Look =
  | typeof OWNER
  | readonly (typeof OWNER)[]
  | "silent"
  | "signed_out"
  | "endless";
const isPaged = (look: Look): look is readonly (typeof OWNER)[] =>
  Array.isArray(look[0]);

const answerTo = (look: Look, page_token: string | undefined) => {
  if (look === "silent" || look === "signed_out") {
    return look;
  }
  if (look === "endless") {
    return { next_page_token: "more", permissions: [...OWNER] };
  }
  const pages = isPaged(look) ? look : [look];
  const at = Number(page_token ?? "0");
  return {
    next_page_token: at + 1 < pages.length ? `${at + 1}` : null,
    permissions: pages[at] ?? [],
  };
};

let made = 0;
/** One call in an account of its own: who can open the first form at each look, then its copy. */
const making = async (
  first: readonly Look[],
  copy: readonly Look[] = [OWNER],
  extra: Omit<There, "takes"> & {
    /** What the copy's publish settings are. */
    readonly publishSettings?: PublishSettings;
    readonly takes?: (
      input: typeof updateFile.input.Type,
      copyId: string
    ) => boolean;
  } = {}
) => {
  made += 1;
  const account = `create-${made}`;
  const forms = formsOf(account);
  const seeded = new Set(forms.keys());
  const copyId = `${account}-copy`;
  const { publishSettings = {}, takes, ...there } = extra;
  const result = await runs(
    createForm,
    { account, ...PARTY },
    {
      onCopy: () => {
        forms.set(
          copyId,
          blankForm(
            copyId,
            { documentTitle: UNTITLED, title: UNTITLED },
            { publishSettings }
          )
        );
        return copyId;
      },
      openTo: (id, look, page_token) => {
        const looks = id === copyId ? copy : first;
        return answerTo(looks[look] ?? looks.at(-1) ?? OWNER, page_token);
      },
      ...there,
      ...(takes && { takes: (input) => takes(input, copyId) }),
    }
  );
  const ids = [...forms.keys()].filter((id) => !seeded.has(id));
  return {
    ...result,
    copyId,
    firstId: ids.find((id) => id !== copyId) ?? "",
    /** Each change of a file in Drive, in order. */
    moves: result.drove.flatMap(({ id, input }) => {
      if (id === copyFile.id) {
        return ["copy"];
      }
      if ("trashed" in input && input.trashed) {
        return [`bin ${"id" in input ? input.id : ""}`];
      }
      return "name" in input && "id" in input
        ? [`name ${input.id} ${input.name}`]
        : [];
    }),
    /** The title each form of this call has now. */
    titles: Object.fromEntries(
      ids.map((id) => [id, forms.get(id)?.info.title])
    ),
    /** The forms the title was sent to. */
    wentTo: result.sent.flatMap(({ body, path }) =>
      JSON.stringify(body ?? null).includes(PARTY.title)
        ? [path.replace("/v1/forms/", "").replace(":batchUpdate", "")]
        : []
    ),
  };
};

test("a form only its owner can open gets its title and its name in Drive, and nothing goes to the bin", async () => {
  const { changes, failure, firstId, moves, success, wentTo } = await making([
    OWNER,
  ]);
  assert.equal(failure, undefined, failure?.message);
  assert.deepEqual(
    changes.map(({ body, path, query }) => ({ body, path, query })),
    [
      {
        body: { info: { title: UNTITLED } },
        path: "/v1/forms",
        query: { unpublished: "true" },
      },
      {
        body: {
          includeFormInResponse: true,
          requests: [
            {
              updateFormInfo: {
                info: { title: "Summer party" },
                updateMask: "title",
              },
            },
          ],
        },
        path: `/v1/forms/${firstId}:batchUpdate`,
        query: undefined,
      },
    ]
  );
  assert.deepEqual(moves, [`name ${firstId} Party (2026)`]);
  assert.deepEqual(wentTo, [firstId]);
  assert.equal(success?.id, firstId);
  assert.equal(success?.title, "Summer party");
  assert.equal(success?.publish_state?.published, false);
  assert.equal(success?.empty_form_left, null);
});

for (const [who, look] of [
  ["an organisation can", EVERYONE],
  ["a target audience can", AUDIENCE],
  ["anyone with the link can", LINK],
  ["somebody on the second page of the list can", [OWNER, EVERYONE]],
  ["Drive names nobody who can", []],
  ["the list does not end", "endless"],
] as const satisfies readonly (readonly [string, Look])[]) {
  test(`where ${who} open it, a private copy gets the title and the empty form goes to the bin`, async () => {
    const { copyId, failure, firstId, moves, success, titles, wentTo } =
      await making([look]);
    assert.equal(failure, undefined, failure?.message);
    assert.deepEqual(moves, [
      "copy",
      `name ${copyId} Party (2026)`,
      `bin ${firstId}`,
    ]);
    assert.deepEqual(wentTo, [copyId]);
    assert.equal(titles[firstId], UNTITLED);
    assert.equal(success?.id, copyId);
    assert.equal(success?.title, "Summer party");
    assert.equal(success?.empty_form_left, null);
  });

  test(`where ${who} open the copy too, both go to the bin, and the title was in neither`, async () => {
    const { copyId, failure, firstId, moves, wentTo } = await making(
      [EVERYONE],
      [look]
    );
    assert.ok(failure instanceof NotCreated, failure?.message);
    assert.equal(failure.reason, "others_can_open");
    assert.deepEqual(failure.forms, [
      { id: copyId, in_bin: true, title: "never_in" },
      { id: firstId, in_bin: true, title: "never_in" },
    ]);
    assert.deepEqual(moves, ["copy", `bin ${copyId}`, `bin ${firstId}`]);
    assert.deepEqual(wentTo, []);
  });

  test(`where ${who} open the form once its title is in, the title comes out before the bin`, async () => {
    const { failure, firstId, moves, titles } = await making([OWNER, look]);
    assert.ok(failure instanceof NotCreated, failure?.message);
    assert.equal(failure.reason, "others_can_open");
    assert.deepEqual(failure.forms, [
      { id: firstId, in_bin: true, title: "taken_out" },
    ]);
    assert.deepEqual(moves, [
      `name ${firstId} Party (2026)`,
      `name ${firstId} ${UNTITLED}`,
      `bin ${firstId}`,
    ]);
    assert.equal(titles[firstId], UNTITLED);
    assert.match(failure.message, /is empty again, and is in the bin\./u);
  });

  test(`where ${who} open the copy once its title is in, the title comes out of it too`, async () => {
    const { copyId, failure, firstId, titles } = await making(
      [EVERYONE],
      [OWNER, look]
    );
    assert.ok(failure instanceof NotCreated, failure?.message);
    assert.deepEqual(failure.forms, [
      { id: copyId, in_bin: true, title: "taken_out" },
      { id: firstId, in_bin: true, title: "never_in" },
    ]);
    assert.equal(titles[copyId], UNTITLED);
  });
}

test("a title that does not come out again is said to be in, also in the bin", async () => {
  let batches = 0;
  const { failure, firstId } = await making([OWNER, EVERYONE], undefined, {
    answer: (sent) => {
      batches += sent.path.endsWith(":batchUpdate") ? 1 : 0;
      return sent.path.endsWith(":batchUpdate") && batches > 1
        ? { body: { error: {} }, status: 503 }
        : google(sent);
    },
  });
  assert.ok(failure instanceof NotCreated);
  assert.deepEqual(failure.forms, [
    { id: firstId, in_bin: true, title: "still_in" },
  ]);
  assert.match(
    failure.message,
    /may still have the title or the name asked for, and is in the bin: whoever could open it still can/u
  );
});

test("a name in Drive that does not come out again is said to be in", async () => {
  const { failure, titles, firstId } = await making(
    [OWNER, EVERYONE],
    undefined,
    { takes: ({ name }) => name !== UNTITLED }
  );
  assert.ok(failure instanceof NotCreated);
  assert.equal(titles[firstId], UNTITLED);
  assert.equal(failure.forms[0]?.title, "still_in");
});

const noBin = {
  takes: ({ trashed }: { readonly trashed?: boolean }) => trashed !== true,
};

test("the bin is claimed only when Drive says so: on every way out the form is named with what is in it", async () => {
  const late = await making([OWNER, EVERYONE], undefined, noBin);
  assert.ok(late.failure instanceof NotCreated);
  assert.deepEqual(late.failure.forms, [
    { id: late.firstId, in_bin: false, title: "taken_out" },
  ]);
  assert.match(late.failure.message, /may not be in the bin/u);
  assert.doesNotMatch(late.failure.message, /is in the bin/u);

  const both = await making([EVERYONE], [EVERYONE], noBin);
  assert.ok(both.failure instanceof NotCreated);
  assert.deepEqual(both.failure.forms, [
    { id: both.copyId, in_bin: false, title: "never_in" },
    { id: both.firstId, in_bin: false, title: "never_in" },
  ]);
  for (const id of [both.copyId, both.firstId]) {
    assert.ok(both.failure.message.includes(id));
  }

  const refused = await making([OWNER], undefined, {
    ...noBin,
    answer: (sent) =>
      sent.path.endsWith(":batchUpdate")
        ? { body: { error: {} }, status: 400 }
        : google(sent),
  });
  assert.ok(refused.failure instanceof NotCreated);
  assert.equal(refused.failure.reason, "stopped");
  assert.notEqual(refused.failure.because, undefined);
  assert.equal(refused.failure.forms[0]?.in_bin, false);

  const silent = await making(["silent"], undefined, noBin);
  assert.ok(silent.failure instanceof NotCreated);
  assert.deepEqual(silent.failure.forms, [
    { id: silent.firstId, in_bin: false, title: "never_in" },
  ]);
});

test("an empty form that stays outside the bin is named beside the form that was made", async () => {
  const { copyId, failure, firstId, success } = await making(
    [EVERYONE],
    [OWNER],
    noBin
  );
  assert.equal(failure, undefined, failure?.message);
  assert.equal(success?.id, copyId);
  assert.equal(success?.empty_form_left, firstId);
});

test("Drive not answering is no word on who can open the form: nothing gets a title, and trying again is the advice", async () => {
  const { failure, firstId, moves, wentTo } = await making(["silent"]);
  assert.ok(failure instanceof NotCreated);
  assert.equal(failure.reason, "drive_silent");
  assert.match(failure.message, /try again/u);
  assert.doesNotMatch(failure.message, /a person makes it/u);
  assert.deepEqual(wentTo, []);
  assert.deepEqual(moves, [`bin ${firstId}`]);

  const later = await making([OWNER, "silent"]);
  assert.ok(later.failure instanceof NotCreated);
  assert.equal(later.failure.reason, "drive_silent");
  assert.deepEqual(later.failure.forms, [
    { id: later.firstId, in_bin: true, title: "taken_out" },
  ]);
});

test("without google-drive nothing is made", async () => {
  const { changes, failure } = await making([OWNER], undefined, {
    noDrive: true,
  });
  assert.equal(failure?._tag, "ServiceUnavailable");
  assert.deepEqual(changes, []);
});

const PUBLISHED = {
  publishState: { isAcceptingResponses: true, isPublished: true },
};
/** Google, where a new form comes published whatever was asked, and closes or does not. */
const publishing =
  (closes: boolean): NonNullable<There["answer"]> =>
  (sent) => {
    if (sent.path === "/v1/forms") {
      return google({ ...sent, query: { unpublished: "false" } });
    }
    return sent.path.endsWith(":setPublishSettings") && !closes
      ? { body: { error: {} }, status: 503 }
      : google(sent);
  };

test("a new form or copy that is published is closed before it gets a title, or not used", async () => {
  const closed = await making([OWNER], undefined, { answer: publishing(true) });
  assert.equal(closed.failure, undefined, closed.failure?.message);
  assert.equal(closed.success?.publish_state?.published, false);
  assert.deepEqual(
    closed.changes.map(({ path }) => path.split(":")[1] ?? "create"),
    ["create", "setPublishSettings", "batchUpdate"]
  );
  const open = await making([OWNER], undefined, { answer: publishing(false) });
  const copied = await making([EVERYONE], [OWNER], {
    answer: (sent) =>
      sent.path.endsWith("-copy:setPublishSettings")
        ? { body: { error: {} }, status: 503 }
        : google(sent),
    publishSettings: PUBLISHED,
  });
  for (const { failure, wentTo } of [open, copied]) {
    assert.ok(failure instanceof NotCreated);
    assert.equal(failure.reason, "not_closed");
    assert.deepEqual(wentTo, []);
  }
});

test("a title Google refuses is Google's refusal, once the form is empty and in the bin", async () => {
  let batches = 0;
  const { failure, firstId, moves } = await making([OWNER], undefined, {
    answer: (sent) => {
      batches += sent.path.endsWith(":batchUpdate") ? 1 : 0;
      return sent.path.endsWith(":batchUpdate") && batches === 1
        ? { body: { error: {} }, status: 400 }
        : google(sent);
    },
  });
  assert.equal(failure?._tag, "ServiceRefused");
  assert.equal(moves.at(-1), `bin ${firstId}`);
});

test("a form or a copy whose answer never comes, or is a redirect, may be there, and is told of", async () => {
  const lost = await making([OWNER], undefined, {
    answer: (sent) => {
      const answer = google(sent);
      return sent.path === "/v1/forms" ? SILENT : answer;
    },
  });
  // Google made it all the same.
  assert.equal(lost.titles[lost.firstId], UNTITLED);
  assert.ok(lost.failure instanceof NotCreated, lost.failure?.message);
  assert.deepEqual(lost.failure.forms, []);

  const redirected = await making([OWNER], undefined, {
    answer: (sent) => {
      const answer = google(sent);
      return sent.path === "/v1/forms" ? { body: "", status: 303 } : answer;
    },
  });
  assert.equal(redirected.titles[redirected.firstId], UNTITLED);

  const copied = await making([EVERYONE], [OWNER], { losesCopy: true });
  assert.equal(copied.titles[copied.copyId], UNTITLED);
  assert.ok(copied.failure instanceof NotCreated, copied.failure?.message);
  assert.deepEqual(copied.failure.forms, [
    { id: copied.firstId, in_bin: true, title: "never_in" },
  ]);
  for (const { failure, wentTo } of [lost, redirected, copied]) {
    assert.ok(failure instanceof NotCreated, failure?.message);
    assert.equal(failure.reason, "stopped");
    assert.equal(failure.maybe_another, true);
    assert.match(failure.message, /There may be one more, an empty/u);
    assert.deepEqual(wentTo, []);
  }
});

test("a sign-in that was taken back is said as such, with its link, whatever is left", async () => {
  const looking = await making(["signed_out"]);
  assert.equal(looking.failure?._tag, "SignInRequired");
  assert.deepEqual(looking.moves, [`bin ${looking.firstId}`]);
  const reading = await making([OWNER], undefined, {
    answer: (sent) => (sent.method === "GET" ? SIGNED_OUT : google(sent)),
  });
  assert.equal(reading.failure?._tag, "SignInRequired");

  const { failure, firstId } = await making([OWNER, "signed_out"], undefined, {
    takes: ({ name }) => name === PARTY.document_title,
  });
  assert.ok(failure instanceof NotCreated, failure?.message);
  assert.equal(failure.reason, "stopped");
  assert.equal(failure.sign_in_url, SIGNED_OUT.sign_in_url);
  assert.deepEqual(failure.forms, [
    { id: firstId, in_bin: false, title: "still_in" },
  ]);
  assert.doesNotMatch(failure.message, /try again/u);
});

test("a form whose request certainly was not sent is not there, and nobody says that it may be", async () => {
  const untaken = new ServiceUnavailable({
    reason: "connect could not take the request, so nothing was sent",
    said: { args: {}, id: "kit.connect-not-asked" },
    service: "google-forms",
  });
  const { failure } = await making([OWNER], undefined, {
    answer: (sent) => (sent.path === "/v1/forms" ? untaken : google(sent)),
  });
  assert.ok(failure instanceof ServiceUnavailable, failure?.message);
  assert.match(failure.message, /nothing was sent$/u);
});

test("nor of one for which connect found nobody at Google", async () => {
  const nobody = new ServiceUnavailable({
    not_sent: true,
    reason: "Google Forms did not answer: it could not be reached",
    service: "google-forms",
  });
  const { failure } = await making([OWNER], undefined, {
    answer: (sent) => (sent.path === "/v1/forms" ? nobody : google(sent)),
  });
  assert.ok(failure instanceof ServiceUnavailable, failure?.message);
  assert.match(failure.message, /it could not be reached$/u);
});

test("a form Google may have made without saying so is told of", async () => {
  const { failure } = await making([OWNER], undefined, {
    answer: (sent) =>
      sent.path === "/v1/forms"
        ? { body: { error: {} }, status: 503 }
        : google(sent),
  });
  assert.ok(failure instanceof NotCreated);
  assert.deepEqual(failure.forms, []);
  assert.equal(failure.maybe_another, true);
  assert.match(failure.message, /There may be one more, an empty/u);
});

test("who may answer a draft cannot open it, so the form is made as it is", async () => {
  const { failure, moves } = await making([
    others(permission("domain", { domain: "example.com" })),
  ]);
  assert.equal(failure, undefined, failure?.message);
  assert.equal(moves.length, 1);
});

test("a form that should be published is left to the function that asks, before anything is made", async () => {
  const { failure, reached } = await runs(createForm, {
    account: "work",
    published: true,
    title: "Summer party",
  });
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.function_id, setPublishSettings.id);
  assert.equal(reached, 0);
});
