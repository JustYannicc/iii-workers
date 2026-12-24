// The choices of a custom field, and project templates: shared by several projects, but one line can
// say all of what each of these does: the field, every choice old and new, and the projects it is
// for. What that would not fit, or cannot be read, is refused. Deleting a choice, or putting another
// in its place on every issue, is in shared-setup.ts and always refuses.
import {
  either,
  exact,
  listAt,
  textAt,
  textsAt,
  whole,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { lacks } from "../lacks.ts";
import {
  ALL_PROJECTS,
  coveredProjects,
  optionNames,
  optionsNow,
  orderNow,
  templateName,
  templateProject,
  theFieldName,
} from "../names/options.ts";
import { projectName } from "../names/places.ts";
import { asks } from "../names/reads.ts";
import { eachOf, hasOnly, isRecord } from "../shows/parts.ts";
import type { JiraMarks } from "./refusing.ts";
import { withId } from "./with-id.ts";

const OPTIONS = "body.options";
const options = (given: Given) => listAt(given, "body", "options");

type Names = "field" | "projects";

/** The field by its name and id, two can share a name, and the projects its choices are for. */
const theField = ({
  most,
  name,
  names,
  text,
}: Pick<LineOf<Names>, "most" | "name" | "names" | "text">) => {
  const covered = names("projects");
  const where =
    covered[0] === ALL_PROJECTS
      ? ALL_PROJECTS
      : `${covered.length === 1 ? "the project" : "the projects"} ${covered.map(whole).join(", ") || "NONE"}`;
  return `the field ${withId({ most, name, text }, "field", "fieldId")} in ${where}`;
};
const CONTEXT = { field: theFieldName, projects: coveredProjects };
const PLACE = ["contextId", "fieldId"];

/** A choice of a call, by what it is called now and its id: two can be called the same. */
const called = (name: string | undefined, id: string | undefined) =>
  name === undefined || id === undefined
    ? undefined
    : `${whole(name)} (id ${id})`;

const isOff = (option: Schema.JsonObject) =>
  option.disabled === undefined || Predicate.isBoolean(option.disabled);

/** New choices, each under the one it belongs to where the field has two steps. */
const added: Show = (value, { names }) => {
  const above = [...names("options")];
  return eachOf(value, (option) => {
    if (
      !isRecord(option) ||
      !hasOnly(option, ["disabled", "optionId", "value"]) ||
      !Predicate.isString(option.value) ||
      option.value === "" ||
      !isOff(option)
    ) {
      return;
    }
    const under =
      option.optionId === undefined
        ? ""
        : called(above.shift(), textAt(option, "optionId"));
    return under === undefined
      ? undefined
      : `${whole(option.value)}${under === "" ? "" : ` under ${under}`}${option.disabled === true ? ", SWITCHED OFF" : ""}`;
  })?.join("; ");
};

const parents = (given: Given) =>
  options(given).flatMap((option) => textAt(option, "optionId") ?? []);
const changed = (given: Given) =>
  options(given).flatMap((option) => textAt(option, "id") ?? []);

/** Choices renamed, switched off or on. */
const renamed: Show = (value, { names }) =>
  eachOf(value, (option, at) => {
    if (
      !isRecord(option) ||
      !hasOnly(option, ["disabled", "id", "value"]) ||
      !isOff(option)
    ) {
      return;
    }
    const { disabled, value: next } = option;
    const old = called(names("options")[at], textAt(option, "id"));
    if (
      old === undefined ||
      (next === undefined && disabled === undefined) ||
      (next !== undefined && (!Predicate.isString(next) || next === ""))
    ) {
      return;
    }
    const to = next === undefined ? [] : [`to ${whole(next)}`];
    const off =
      disabled === undefined
        ? []
        : [disabled === true ? "SWITCHED OFF" : "switched on"];
    return `${old} ${[...to, ...off].join(", ")}`;
  })?.join("; ");

const moved = (given: Given) => textsAt(given, "body", "customFieldOptionIds");
const after = (given: Given) => textAt(given, "body", "after");
const movedAndAfter = (given: Given) => {
  const place = after(given);
  return place === undefined ? moved(given) : [...moved(given), place];
};

const SEEN =
  "Everybody who fills in the field sees it, in every project it is for.";

/** Whether a template takes a project's set-up along, or keeps to what the project itself uses. */
const COPIES = "body.templateFromProjectRequest.templateGenerationOptions";

export const choices: JiraMarks = {
  "api::create-custom-field-option": {
    asks: asks({
      also: { [OPTIONS]: added },
      names: { ...CONTEXT, options: optionNames(parents) },
      said: PLACE,
      says: (call) => `Add choices to ${theField(call)}, for everyone`,
    }),
    mark: "sends",
    refusedFor: lacks(OPTIONS, "has to hold a choice"),
    why: SEEN,
  },
  "api::remove-template": {
    asks: asks({
      names: { project: templateProject, template: templateName },
      said: ["templateKey"],
      says: ({ name, text }) =>
        `Delete the project template ${whole(name("template"))} (key ${whole(text("templateKey"))}), made from the project ${whole(name("project"))}, for everyone, perhaps for good: Atlassian does not say that it can be brought back`,
    }),
    mark: "sends",
    why: "Nobody can make a project from it any more.",
  },
  "api::reorder-custom-field-options": {
    asks: asks({
      names: { ...CONTEXT, options: optionNames(movedAndAfter) },
      said: [
        ...PLACE,
        "body.after",
        "body.customFieldOptionIds",
        "body.position",
      ],
      says: (call) => {
        const names = call.names("options");
        const ids = moved(call.given);
        const each = ids
          .map((id, at) => called(names[at], id) ?? "")
          .join(", ");
        const place = call.text("body.position");
        const where =
          place === ""
            ? `right after ${called(names[ids.length], after(call.given)) ?? ""}`
            : `to be ${place.toLowerCase()}`;
        return `Move the choices ${each} ${where} in ${theField(call)}, for everyone`;
      },
    }),
    before: orderNow,
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.customFieldOptionIds", "has to name the choices")(given) ??
      ((after(given) === undefined) ===
      (textAt(given, "body", "position") === undefined)
        ? "body.after or body.position has to say where to, one of the two"
        : undefined),
    why: SEEN,
  },
  "api::save-template": {
    asks: asks({
      also: {
        "body.templateDescription": words("about"),
        "body.templateFromProjectRequest.templateType": exact("of the type"),
        [`${COPIES}.enableScreenDelegatedAdminSupport`]: either(
          "with copies of its screens",
          "sharing its screens"
        ),
        [`${COPIES}.enableWorkflowDelegatedAdminSupport`]: either(
          "with copies of its workflows",
          "sharing its workflows"
        ),
      },
      names: {
        project: projectName("body.templateFromProjectRequest.projectId"),
      },
      said: ["body.templateFromProjectRequest.projectId", "body.templateName"],
      says: ({ name, text }) =>
        `Save the project ${whole(name("project"))} as the project template ${whole(text("body.templateName"))}, for everyone who may make projects`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.templateName", "has to be its name")(given) ??
      lacks(
        "body.templateFromProjectRequest.projectId",
        "has to name the project"
      )(given) ??
      lacks(
        "body.templateFromProjectRequest.templateType",
        "has to be LIVE or SNAPSHOT"
      )(given),
    why: "Others make projects from it.",
  },
  "api::update-custom-field-option": {
    asks: asks({
      also: { [OPTIONS]: renamed },
      names: { ...CONTEXT, options: optionNames(changed) },
      said: PLACE,
      says: (call) =>
        `Change choices of ${theField(call)}${options(call.given).some((option) => textAt(option, "value") !== undefined) ? ". A new name shows on EVERY issue that has the choice" : ", for everyone"}`,
    }),
    before: optionsNow(changed),
    mark: "sends",
    refusedFor: lacks(OPTIONS, "has to hold a choice"),
    why: "Every issue that has the choice shows its new name.",
  },
};
