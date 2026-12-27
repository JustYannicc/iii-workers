// The choices of a custom field, and project templates: shared by several projects, but one line can
// say all of what each of these does: the field, every choice old and new, and the projects it is
// for. What that would not fit, or cannot be read, is refused. Deleting a choice, or putting another
// in its place on every issue, is in shared-setup.ts and always refuses.
import {
  either,
  listAt,
  quoted,
  shownId,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { lacks } from "../lacks.ts";
import {
  ALL_PROJECTS,
  coveredProjects,
  namesBelow,
  optionNames,
  optionsNow,
  orderNow,
  parentOf,
  templateName,
  templateProject,
  theFieldName,
  tooManyProjects,
} from "../names/options.ts";
import { projectName } from "../names/places.ts";
import { asks } from "../names/reads.ts";
import { eachOf, hasOnly, isRecord } from "../shows/parts.ts";
import type { JiraMarks } from "./refusing.ts";
import { named } from "./with-id.ts";

const OPTIONS = "body.options";
const options = (given: Given) => listAt(given, "body", "options");

type Names = "field" | "projects";

const WITH_KEY = /^(?<name>.*) \((?<key>[A-Z][A-Z\d_]*)\)$/su;
/** A project by its key, whole, and its name, which may be cut before it. */
const projectSaid = (said: string, most: number) => {
  const { key, name } = WITH_KEY.exec(said)?.groups ?? {};
  return key === undefined || name === undefined
    ? whole(said)
    : `${quoted(name, most)} (${wholeId(key)})`;
};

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
      ? `${ALL_PROJECTS} without choices of their own`
      : `${covered.length === 1 ? "project" : "projects"} ${covered.map((each) => projectSaid(each, most)).join(", ") || "NONE"}`;
  return `the field ${named(name("field"), text("fieldId").replace("customfield_", ""), most)} in ${where}`;
};
const CONTEXT = { field: theFieldName, projects: coveredProjects };
const PLACE = ["contextId", "fieldId"];

/** A choice of a call, by what it is called now and its id: two can be called the same. */
const called = (
  name: string | undefined,
  id: string | undefined,
  most: number
) =>
  name === undefined || id === undefined ? undefined : named(name, id, most);

const isOff = (option: Schema.JsonObject) =>
  option.disabled === undefined || Predicate.isBoolean(option.disabled);

/** New choices, each under the one it belongs to where the field has two steps. */
const added: Show = (value, { most, names }) => {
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
        : called(above.shift(), textAt(option, "optionId"), most);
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
const renamed: Show = (value, { most, names }) =>
  eachOf(value, (option, at) => {
    if (
      !isRecord(option) ||
      !hasOnly(option, ["disabled", "id", "value"]) ||
      !isOff(option)
    ) {
      return;
    }
    const { disabled, value: next } = option;
    const old = called(names("options")[at], textAt(option, "id"), most);
    if (
      old === undefined ||
      (next === undefined && disabled === undefined) ||
      (next !== undefined && (!Predicate.isString(next) || next === ""))
    ) {
      return;
    }
    const to = next === undefined ? [] : [`to ${quoted(next, most)}`];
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

const noChoice = lacks(OPTIONS, "has to hold a choice");
const switchedOff = (given: Given) =>
  options(given).flatMap((option) =>
    valueAt(option, "disabled") === true ? (textAt(option, "id") ?? []) : []
  );

const SEEN =
  "Everybody who fills in the field sees it, in every project it is for.";

/**
 * Whether a template copies a project's set-up or goes on sharing it. Atlassian: later changes to
 * settings apply to every project made with it, unless they are copied.
 * https://support.atlassian.com/jira-software-cloud/docs/use-a-custom-template-to-create-a-new-project/
 */
const TYPES = new Set(["LIVE", "SNAPSHOT"]);
const COPIES = "body.templateFromProjectRequest.templateGenerationOptions";
const SCREENS = `${COPIES}.enableScreenDelegatedAdminSupport`;
const WORKFLOWS = `${COPIES}.enableWorkflowDelegatedAdminSupport`;

export const choices: JiraMarks = {
  "api::create-custom-field-option": {
    asks: asks({
      also: { [OPTIONS]: added },
      names: { ...CONTEXT, options: optionNames(parents) },
      said: PLACE,
      says: (call) => `Add choices to ${theField(call)}, for everyone`,
    }),
    mark: "sends",
    refusedFor: (given) => tooManyProjects(given) ?? noChoice(given),
    why: SEEN,
  },
  "api::remove-template": {
    asks: asks({
      names: { project: templateProject, template: templateName },
      said: ["templateKey"],
      says: ({ most, name, text }) =>
        `Delete the project template ${quoted(name("template"), most)} (key ${whole(shownId(text("templateKey")))}), made from ${name("project") === "" ? "a project Jira does not name" : `the project ${whole(name("project"))}, which stays`}, for everyone, perhaps for good: Atlassian does not say that it can be brought back`,
    }),
    mark: "sends",
    why: "Nobody can make a project from it any more.",
  },
  "api::reorder-custom-field-options": {
    asks: asks({
      names: {
        ...CONTEXT,
        options: optionNames(movedAndAfter),
        parent: parentOf(movedAndAfter),
      },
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
          .map((id, at) => called(names[at], id, call.most) ?? "")
          .join(", ");
        const place = call.text("body.position");
        const parent = call.name("parent");
        const under = parent === "" ? "" : ` under ${whole(parent)}`;
        const where =
          place === ""
            ? `right after ${called(names[ids.length], after(call.given), call.most) ?? ""}`
            : `to be ${place.toLowerCase()}`;
        return `Move the choices ${each} ${where}${under} in ${theField(call)}, for everyone`;
      },
    }),
    before: orderNow(moved),
    mark: "sends",
    refusedFor: (given) =>
      tooManyProjects(given) ??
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
        "body.templateDescription": (value, { most }) =>
          `about ${quoted(textAt({ value }, "value") ?? "", most, quotedText)}`,
        "body.templateFromProjectRequest.templateType": (value) =>
          TYPES.has(textAt({ value }, "value") ?? "")
            ? `${textAt({ value }, "value")}, unexplained by Atlassian`
            : undefined,
        [SCREENS]: either("copies screens", "SHARES screens"),
        [WORKFLOWS]: either("copies workflows", "SHARES workflows"),
      },
      names: {
        project: projectName("body.templateFromProjectRequest.projectId"),
      },
      said: ["body.templateFromProjectRequest.projectId", "body.templateName"],
      says: ({ most, name, text }) =>
        `Save project ${named(name("project"), text("body.templateFromProjectRequest.projectId"), most)} as template ${quoted(text("body.templateName"), most)}, for whom Jira admins let. Later changes to what it shares reach all made from it`,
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
      )(given) ??
      lacks(SCREENS, "has to say whether the screens are copied")(given) ??
      lacks(WORKFLOWS, "has to say whether the workflows are copied")(given),
    why: "Others make projects from it.",
  },
  "api::update-custom-field-option": {
    asks: asks({
      also: { [OPTIONS]: renamed },
      names: {
        ...CONTEXT,
        below: namesBelow(switchedOff),
        options: optionNames(changed),
      },
      said: PLACE,
      says: (call) => {
        const below = call.names("below");
        const isRenaming = options(call.given).some(
          (option) => textAt(option, "value") !== undefined
        );
        return [
          `Change choices of ${theField(call)}${isRenaming ? "" : ", for everyone"}`,
          isRenaming &&
            "EVERY issue shows the new name; filters, boards, rules by the old may break",
          below.length > 0 &&
            `Atlassian does not say what becomes of those below: ${below.map(whole).join(", ")}`,
        ]
          .filter((part) => part !== false)
          .join(". ");
      },
    }),
    before: optionsNow(changed),
    mark: "sends",
    refusedFor: (given) => tooManyProjects(given) ?? noChoice(given),
    why: "Every issue that has the choice shows its new name.",
  },
};
