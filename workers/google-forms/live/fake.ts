// A fake of the Google Forms API for the stand-in (packages/google-suite/live): forms, their
// answers and watches per account, in memory (live/store.ts), answered in the shapes Google
// documents. Bodies are decoded strictly, so a field Google does not know is refused. Only what
// this worker calls is here.
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms
import { Schema } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import {
  BatchBody,
  CreateBody,
  CreateWatch,
  Request,
  SetPublishSettings,
} from "./google-requests.ts";
import { updated } from "./masks.ts";
import { blankForm, formJson, formsOf, newId, nextRevision } from "./store.ts";
import type { Form } from "./store.ts";

const refuse = (status: number, message: string) => ({
  body: { error: { code: status, message } },
  status,
});

const ok = (body: unknown) => ({ body, status: 200 });

const noRoute = (method: string, path: string) =>
  refuse(404, `The stand-in has no route for ${method} ${path}.`);

const strict = { onExcessProperty: "error" } as const;

const decode = <A>(schema: Schema.Codec<A, unknown>, body: unknown) =>
  Schema.decodeUnknownResult(schema, strict)(body);

const setPublishSettings = (form: Form, body: unknown) => {
  if (form.publishSettings === undefined) {
    return refuse(
      400,
      "Legacy forms aren't supported because they don't have the publishSettings field."
    );
  }
  const decoded = decode(SetPublishSettings, body);
  if (decoded._tag === "Failure") {
    return refuse(400, `Invalid request: ${decoded.failure.message}`);
  }
  const state = decoded.success.publishSettings.publishState;
  if (state.isAcceptingResponses && !state.isPublished) {
    return refuse(400, "An unpublished form cannot accept responses.");
  }
  form.publishSettings = { publishState: { ...state } };
  return ok({ formId: form.formId, publishSettings: form.publishSettings });
};

/** Why a request cannot apply; nothing of the batch is applied then. */
class RefusedError extends Error {
  override name = "RefusedError";
}

// Question ids are hexadecimal, as Google's are.
let questions = 0x5a_00_00_00;
const hexId = () => {
  questions += 1;
  return questions.toString(16);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const at = (form: Form, index: number, inserting = false) => {
  if (index < 0 || index > form.items.length - (inserting ? 0 : 1)) {
    throw new RefusedError(`No item at index ${index}.`);
  }
  return index;
};

const infoOf = Schema.decodeUnknownSync(
  Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    documentTitle: Schema.String,
    title: Schema.String,
  })
);

const applyOne = (form: Form, request: Request): Record<string, unknown> => {
  if ("updateSettings" in request) {
    // Only the fields the mask names change, as Google does.
    const { settings, updateMask } = request.updateSettings;
    const next = { ...form.settings };
    for (const field of updateMask.split(",")) {
      if (field === "quizSettings.isQuiz") {
        next.quizSettings = settings.quizSettings;
      } else if (field === "emailCollectionType") {
        next.emailCollectionType = settings.emailCollectionType;
      } else {
        throw new RefusedError(`Unknown field in updateMask: ${field}`);
      }
    }
    form.settings = next;
    return {};
  }
  if ("updateFormInfo" in request) {
    const { info, updateMask } = request.updateFormInfo;
    form.info = infoOf({
      title: "",
      ...updated(form.info, info, updateMask),
    });
    return {};
  }
  if ("createItem" in request) {
    const itemId = newId("i");
    const index = at(form, request.createItem.location.index, true);
    // A question gets an id of its own, which answers name it by; other items get none.
    const { item } = request.createItem;
    const question = item.questionItem;
    const questionId = isRecord(question) ? hexId() : undefined;
    form.items.splice(index, 0, {
      ...item,
      itemId,
      ...(isRecord(question) && questionId !== undefined
        ? {
            questionItem: {
              ...question,
              question: {
                ...(isRecord(question.question) ? question.question : {}),
                questionId,
              },
            },
          }
        : {}),
    });
    return {
      createItem: {
        itemId,
        ...(questionId === undefined ? {} : { questionId: [questionId] }),
      },
    };
  }
  if ("deleteItem" in request) {
    form.items.splice(at(form, request.deleteItem.location.index), 1);
    return {};
  }
  if ("moveItem" in request) {
    const [item] = form.items.splice(
      at(form, request.moveItem.originalLocation.index),
      1
    );
    form.items.splice(
      at(form, request.moveItem.newLocation.index, true),
      0,
      item ?? {}
    );
    return {};
  }
  if ("updateItem" in request) {
    const { item, location, updateMask } = request.updateItem;
    const index = at(form, location.index);
    form.items[index] = updated(form.items[index], item, updateMask);
    return {};
  }
  return {};
};

const batchUpdate = (forms: Map<string, Form>, form: Form, body: unknown) => {
  const given = decode(BatchBody, body);
  if (given._tag === "Failure") {
    return refuse(400, `Invalid request: ${given.failure.message}`);
  }
  const required = given.success.writeControl?.requiredRevisionId;
  if (required !== undefined && required !== form.revisionId) {
    return refuse(400, "The required revision ID is not the latest.");
  }
  // All or nothing: work on a copy and keep it only if every request applied.
  const copy = structuredClone(form);
  try {
    const replies = given.success.requests.map((request) =>
      applyOne(copy, Schema.decodeUnknownSync(Request, strict)(request))
    );
    copy.revisionId = nextRevision(copy);
    forms.set(copy.formId, copy);
    return ok({
      ...(given.success.includeFormInResponse === true
        ? { form: formJson(copy) }
        : {}),
      replies,
      writeControl: { requiredRevisionId: copy.revisionId },
    });
  } catch (error) {
    if (error instanceof RefusedError || Schema.isSchemaError(error)) {
      return refuse(400, `Invalid requests: ${error.message}`);
    }
    throw error;
  }
};

const createForm = (
  forms: Map<string, Form>,
  body: unknown,
  query: Readonly<Record<string, string>> | undefined
) => {
  const given = decode(CreateBody, body);
  if (given._tag === "Failure") {
    return refuse(400, `Only info.title and info.documentTitle may be set.`);
  }
  const { info } = given.success;
  const form = blankForm(newId("form"), {
    documentTitle: info.documentTitle ?? info.title,
    title: info.title,
  });
  form.publishSettings = {
    publishState:
      query?.unpublished === "true"
        ? { isAcceptingResponses: false, isPublished: false }
        : { isAcceptingResponses: true, isPublished: true },
  };
  forms.set(form.formId, form);
  return ok(formJson(form));
};

// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms.responses/list
// A page token is the filter and the index the next page starts at; Google refuses a token used
// with another filter.
const pageOf = <A>(
  matching: readonly A[],
  filter: string | undefined,
  query: Readonly<Record<string, string>> | undefined
) => {
  const [tokenFilter = "", tokenStart = "0"] = (query?.pageToken ?? "").split(
    "|"
  );
  // Google refuses a token used with another filter: no page.
  const valid =
    query?.pageToken === undefined || tokenFilter === (filter ?? "");
  const start = Number(tokenStart);
  const size = Number(query?.pageSize ?? "5000");
  const next = start + size < matching.length ? start + size : undefined;
  return valid
    ? {
        items: matching.slice(start, start + size),
        next: next === undefined ? undefined : `${filter ?? ""}|${next}`,
      }
    : undefined;
};

const listResponses = (
  form: Form,
  query: Readonly<Record<string, string>> | undefined
) => {
  const filter = query?.filter;
  const after = /^timestamp > (?<time>\S+)$/u.exec(filter ?? "")?.groups?.time;
  if (filter !== undefined && after === undefined) {
    return refuse(400, `Unsupported filter: ${filter}`);
  }
  const page = pageOf(
    form.responses.filter(
      (each) =>
        after === undefined ||
        Date.parse(String(each.lastSubmittedTime)) > Date.parse(after)
    ),
    filter,
    query
  );
  if (page === undefined) {
    return refuse(400, "The page token was made for another filter.");
  }
  return ok({
    ...(page.items.length === 0 ? {} : { responses: page.items }),
    ...(page.next === undefined ? {} : { nextPageToken: page.next }),
  });
};

const responses = (
  form: Form,
  rest: string,
  query?: Record<string, string>
) => {
  if (rest === "") {
    return listResponses(form, query);
  }
  const found = form.responses.find(
    (each) => each.responseId === decodeURIComponent(rest.slice(1))
  );
  return found === undefined
    ? refuse(404, "Requested entity was not found.")
    : ok({ ...found, formId: form.formId });
};

const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

const createWatch = (form: Form, body: unknown) => {
  const given = decode(CreateWatch, body);
  if (given._tag === "Failure") {
    return refuse(400, `Invalid request: ${given.failure.message}`);
  }
  const { watch, watchId } = given.success;
  if (form.watches.some((each) => each.eventType === watch.eventType)) {
    return refuse(409, `A ${watch.eventType} watch already exists.`);
  }
  const now = Date.now();
  const made = {
    ...watch,
    createTime: new Date(now).toISOString(),
    expireTime: new Date(now + SEVEN_DAYS).toISOString(),
    id: watchId ?? newId("w"),
    state: "ACTIVE" as const,
  };
  form.watches.push(made);
  return ok(made);
};

const watches = (form: Form, method: string, rest: string, body: unknown) => {
  if (rest === "") {
    return method === "POST"
      ? createWatch(form, body)
      : ok(form.watches.length === 0 ? {} : { watches: form.watches });
  }
  const renewing = rest.endsWith(":renew");
  const id = decodeURIComponent(rest.slice(1).replace(/:renew$/u, ""));
  const watch = form.watches.find((each) => each.id === id);
  if (watch === undefined) {
    return refuse(404, "Requested entity was not found.");
  }
  if (renewing) {
    watch.expireTime = new Date(Date.now() + SEVEN_DAYS).toISOString();
    watch.state = "ACTIVE";
    return ok(watch);
  }
  form.watches = form.watches.filter((each) => each !== watch);
  return ok({});
};

const PATH =
  /^\/v1\/forms\/(?<form>[^/:]+)(?<action>:setPublishSettings|:batchUpdate)?(?:\/(?<kind>responses|watches)(?<rest>\/[^/]+)?)?$/u;

const fake: Fake = {
  answer: ({ account, body, method, path, query }) => {
    const forms = formsOf(account);
    if (path === "/v1/forms" && method === "POST") {
      return createForm(forms, body, query);
    }
    const match = PATH.exec(path);
    if (match === null) {
      return noRoute(method, path);
    }
    const form = forms.get(decodeURIComponent(match.groups?.form ?? ""));
    if (form === undefined) {
      return refuse(404, "Requested entity was not found.");
    }
    const { action, kind, rest = "" } = match.groups ?? {};
    if (kind === "responses") {
      return responses(form, rest, query);
    }
    if (kind === "watches") {
      return watches(form, method, rest, body);
    }
    if (action === ":setPublishSettings") {
      return setPublishSettings(form, body);
    }
    if (action === ":batchUpdate") {
      return batchUpdate(forms, form, body);
    }
    return method === "GET" ? ok(formJson(form)) : noRoute(method, path);
  },
  service: "google-forms",
};

export default fake;
