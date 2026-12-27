// A whole space, its templates, and who gets onto the site. One line can name the space, whom it
// opens to and what goes with it.
import {
  addressList,
  countSaid,
  either,
  exact,
  listAt,
  quoted,
  textAt,
  valueAt,
  whole,
  wholeId,
  wholeList,
  words,
} from "atlassian";
import type { LineOf } from "atlassian";
import { Predicate } from "effect";
import { quotedText } from "person-approval/line";

import { rightSaid, saysWhose } from "../apart.ts";
import { ofSpace, spaceNow, whatItIs } from "../before.ts";
import {
  changesNothing,
  firstOf,
  hasField,
  holdsFields,
  lacks,
  only,
  saidName,
} from "../lacks.ts";
import { groupNames, levelChosen, spaceLevelNow } from "../names/access.ts";
import { asks, idAt } from "../names/reads.ts";
import {
  homePage,
  pagesInside,
  rightTaken,
  rolesForAll,
  rolesGiven,
  rolesNow,
  labelsLost,
  templateAbout,
  templateNames,
  templateSpace,
  themeNow,
} from "../names/spaces.ts";
import { spaceOfId, spaceOfKey } from "../names/things.ts";
import { OTHERWISE, hasOnly, roles, templateLabels, whom } from "../shows.ts";
import { badText, storageText } from "../texts.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const theSpace = ({ name }: Pick<LineOf<"space">, "name">) =>
  `the space ${whole(name("space"))}`;
const bySpaceKey = { space: spaceOfKey() };
/** Atlassian documents both old functions as closed to apps, and a sign-in may count as one. */
const bySpaceKeyOld = {
  space: {
    ...bySpaceKey.space,
    description:
      "The space's name. Atlassian says that apps cannot use this function: confluence::api::set-space-role-assignments gives and takes roles instead.",
  },
};
const bySpaceId = { space: spaceOfId("id") };

const RIGHTS =
  "who gets in is a step of its own: confluence::api::set-space-role-assignments";
const NEW_SPACE = {
  "body.alias": exact("at the address"),
  "body.key": exact("with the key"),
};
const PLAIN = only("body.description.plain.representation", "plain");
const aName = lacks("body.name", "has to be its name");
const SETS_UP =
  "A place on the site others can find, and automation can start from it.";

const spaceOpen = "for everyone the site opens new spaces to";

const BOTH =
  "has to be there, as confluence::api-v1::get-space-settings answers it when it stays: Atlassian does not say what becomes of one left out";

const levelBefore = whatItIs((at, given) =>
  at.send({
    method: "GET",
    params: { space: idAt(given, "id") },
    path: `${at.v2}/spaces/{space}/classification-level/default`,
  })
);

const templated = {
  "body.body.storage.value": storageText("with the text"),
  "body.description": words("about"),
  "body.labels": templateLabels,
};
const TEMPLATE = [
  "body.body.storage.representation",
  "body.name",
  "body.space.key",
  "body.templateType",
];
const templateChecks = firstOf(
  aName,
  lacks(
    "body.space.key",
    "has to say the space: without one it is for the whole site"
  ),
  holdsFields("body.space", "body.body", "body.body.storage"),
  only("body.body.storage.representation", "storage"),
  only("body.templateType", "page"),
  badText("body.body.storage")
);

export const spaces: ConfluenceMarks = {
  "api-v1::add-permission-to-space": {
    asks: asks({
      names: {
        ...bySpaceKeyOld,
        groups: groupNames(["body.subject.identifier"]),
      },
      said: [
        "body.operation.key",
        "body.operation.target",
        "body.subject.identifier",
        "body.subject.type",
        "spaceKey",
      ],
      says: (call) =>
        `Give ${whom(call, call.text("body.subject.type"), call.text("body.subject.identifier")) ?? ""} the right to ${call.text("body.operation.key")} (${call.text("body.operation.target")}) in ${theSpace(call)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.subject.identifier", "has to say who"),
    why: "Gives somebody a right they did not have.",
    without: { "body._links": "it is what an answer has" },
  },
  "api-v1::create-content-template": {
    asks: asks({
      also: templated,
      names: { space: spaceOfKey("body.space.key") },
      said: TEMPLATE,
      says: (call) =>
        `Add the template ${quoted(call.text("body.name"), call.most)} to ${theSpace(call)}, for everyone in it`,
    }),
    mark: "sends",
    refusedFor: templateChecks,
    why: "Everyone in the space can use it.",
  },
  "api-v1::create-private-space": {
    asks: asks({
      also: { ...NEW_SPACE, "body.description.plain.value": words("about") },
      said: ["body.description.plain.representation", "body.name"],
      says: ({ most, text }) =>
        `Create the space ${quoted(text("body.name"), most)}, seen by you alone and the site's admins`,
    }),
    mark: "sends",
    refusedFor: firstOf(aName, holdsFields("body.description"), PLAIN),
    why: SETS_UP,
    without: { "body.permissions": RIGHTS },
  },
  "api-v1::create-space": {
    asks: asks({
      also: { ...NEW_SPACE, "body.description.plain.value": words("about") },
      said: ["body.description.plain.representation", "body.name"],
      says: ({ most, text }) =>
        `Create the space ${quoted(text("body.name"), most)}, ${spaceOpen}`,
    }),
    mark: "sends",
    refusedFor: firstOf(aName, holdsFields("body.description"), PLAIN),
    why: SETS_UP,
    without: { "body.permissions": RIGHTS },
  },
  "api-v1::delete-space": {
    asks: asks({
      names: { ...bySpaceKey, pages: pagesInside },
      said: ["spaceKey"],
      says: (call) =>
        `Delete FOR GOOD ${theSpace(call)} (${wholeId(call.text("spaceKey"))}) with its ${countSaid(call.name("pages"))} pages and all else in it. By hand in Confluence it would go to the trash first`,
    }),
    before: spaceNow,
    mark: "sends",
    why: "Takes everything in it from everyone, past the trash.",
  },
  "api-v1::remove-permission": {
    asks: asks({
      names: { ...bySpaceKeyOld, right: rightTaken },
      said: ["id", "spaceKey"],
      says: (call) =>
        `Take a right in ${theSpace(call)} away: ${rightSaid(call.name("right"))}. Without the right to read it, all others go too. ${OTHERWISE}`,
    }),
    mark: "sends",
    refusedFor: (given) => {
      const right = textAt(given, "names", "right");
      return right === undefined || saysWhose(right)
        ? undefined
        : "names.right has to say whose right it is with the whole account id, as in Ada Example (id 712020:5b10): delete page";
    },
    why: "Takes a right from somebody.",
  },
  "api-v1::remove-template": {
    asks: asks({
      names: templateNames("contentTemplateId"),
      said: ["contentTemplateId"],
      says: (call) =>
        `Delete the template ${quoted(call.name("title"), call.most)} of ${theSpace(call)} for good; a changed blueprint goes back to the site's`,
    }),
    before: whatItIs((at, given) =>
      at.send({
        method: "GET",
        params: { id: idAt(given, "contentTemplateId") },
        path: `${at.v1}/template/{id}`,
        query: { expand: "body.storage" },
      })
    ),
    mark: "sends",
    why: "Takes it from everyone in the space.",
  },
  "api-v1::reset-space-theme": {
    asks: asks({
      names: { ...bySpaceKey, now: themeNow },
      said: ["spaceKey"],
      says: (call) =>
        `Put the look of ${theSpace(call)} back from ${whole(call.name("now"))} to the site's, for everyone`,
    }),
    before: whatItIs(ofSpace("theme")),
    mark: "sends",
    why: "Everyone in the space sees its look.",
  },
  "api-v1::set-space-theme": {
    asks: asks({
      names: { ...bySpaceKey, now: themeNow },
      said: ["body.themeKey", "spaceKey"],
      says: (call) =>
        `Change the look of ${theSpace(call)} from the theme ${whole(call.name("now"))} to ${whole(call.text("body.themeKey"))}, for everyone`,
    }),
    before: whatItIs(ofSpace("theme")),
    mark: "sends",
    why: "Everyone in the space sees its look.",
  },
  "api-v1::update-content-template": {
    asks: asks({
      also: templated,
      names: {
        ...templateNames("body.templateId"),
        about: templateAbout,
        key: templateSpace,
        loses: labelsLost,
      },
      said: [...TEMPLATE, "body.templateId"],
      says: (call) =>
        `Replace the template ${quoted(call.name("title"), call.most)} of ${theSpace(call)} by ${quoted(call.text("body.name"), call.most)}, for everyone in it${call.names("loses").length === 0 ? "" : `, OFF it the labels ${wholeList(call.names("loses"))}`}${call.name("about") === call.text("body.description") ? "" : `, no longer about ${call.name("about") === "" ? "nothing" : quoted(call.name("about"), call.most, quotedText)}`}`,
    }),
    before: whatItIs((at, given) =>
      at.send({
        method: "GET",
        params: { id: idAt(given, "body.templateId") },
        path: `${at.v1}/template/{id}`,
        query: { expand: "body.storage" },
      })
    ),
    mark: "sends",
    refusedFor: firstOf(
      templateChecks,
      (given) =>
        textAt(given, "names", "key") === textAt(given, "body", "space", "key")
          ? undefined
          : "body.space.key has to be the space the template is in",
      hasField(
        "body.description",
        'has to be what it is about, "" for nothing'
      ),
      hasField("body.labels", "have to be all it gets, [] for none"),
      saidName("loses", "which labels go off it")
    ),
    why: "Everyone in the space can use it.",
  },
  "api-v1::update-space": {
    asks: asks({
      also: {
        "body.description.plain.value": words("about"),
        "body.homepage": (value, { most, name }) =>
          hasOnly(value, ["id"]) && textAt(value, "id") !== undefined
            ? `with the home page ${quoted(name("home"), most)}`
            : undefined,
        "body.name": words("named", whole),
        "body.status": (value) =>
          value === "archived"
            ? "ARCHIVED, so it closes for everyone"
            : "open again",
      },
      names: { ...bySpaceKey, home: homePage },
      said: ["body.description.plain.representation", "spaceKey"],
      says: (call) => `Change ${theSpace(call)} for everyone`,
    }),
    before: spaceNow,
    mark: "sends",
    refusedFor: firstOf(
      changesNothing(
        "body.description",
        "body.homepage",
        "body.name",
        "body.status"
      ),
      holdsFields("body.description"),
      PLAIN,
      only("body.status", "archived", "current"),
      (given) =>
        valueAt(given, "body", "name") === undefined ||
        Predicate.isString(valueAt(given, "body", "name"))
          ? undefined
          : "body.name has to be its name"
    ),
    why: "Everyone in the space sees it, and an archived one closes for them.",
    without: { "body.type": "Atlassian does not say what it does" },
  },
  "api-v1::update-space-settings": {
    asks: asks({
      also: {
        "body.contentMode": exact("pages shown"),
        "body.routeOverrideEnabled": either(
          "apps may take over its address",
          "apps may not take over its address"
        ),
      },
      names: bySpaceKey,
      said: ["spaceKey"],
      says: (call) => `Change the settings of ${theSpace(call)} for everyone`,
    }),
    before: whatItIs(ofSpace("settings")),
    mark: "sends",
    refusedFor: firstOf(
      hasField("body.contentMode", BOTH),
      hasField("body.routeOverrideEnabled", BOTH)
    ),
    why: "Everyone in the space gets it.",
  },
  "api::create-space": {
    asks: asks({
      also: { ...NEW_SPACE, "body.description.value": words("about") },
      said: [
        "body.createPrivateSpace",
        "body.description.representation",
        "body.name",
      ],
      says: ({ given, most, text }) =>
        `Create the space ${quoted(text("body.name"), most)}, ${valueAt(given, "body", "createPrivateSpace") === true ? "seen by you alone and the site's admins" : spaceOpen}`,
    }),
    mark: "sends",
    refusedFor: firstOf(
      aName,
      only("body.description.representation", "plain")
    ),
    why: SETS_UP,
    without: {
      "body.copySpaceAccessConfiguration": RIGHTS,
      "body.roleAssignments": RIGHTS,
      "body.templateKey": "nobody would be shown what the template brings",
    },
  },
  "api::delete-space-default-classification-level": {
    asks: asks({
      names: { ...bySpaceId, now: spaceLevelNow },
      said: ["id"],
      says: (call) =>
        `Take the classification ${whole(call.name("now"))} off ${theSpace(call)}: everything in it without its own falls back to the company's`,
    }),
    before: levelBefore,
    mark: "sends",
    why: "Reclassifies what everyone in the space works on.",
  },
  "api::invite-by-email": {
    asks: asks({
      also: { "body.emails": addressList("to") },
      said: [],
      says: () =>
        "INVITE people to the whole Confluence site, by mail. It may cost a licence for each",
    }),
    mark: "sends",
    refusedFor: lacks("body.emails", "has to say whom"),
    why: "Mails people and lets them onto the site.",
  },
  "api::put-space-default-classification-level": {
    asks: asks({
      names: { ...bySpaceId, level: levelChosen, now: spaceLevelNow },
      said: ["body.id", "id"],
      says: (call) =>
        `Classify everything in ${theSpace(call)} that has no level of its own as ${whole(call.name("level"))} instead of ${whole(call.name("now"))}`,
    }),
    before: levelBefore,
    mark: "sends",
    refusedFor: lacks("body.id", "has to be the level"),
    why: "Reclassifies what everyone in the space works on.",
  },
  "api::set-space-role-assignments": {
    asks: asks({
      also: { body: roles },
      givesNothing: (given, id) =>
        listAt(given, "body").every(
          (assignment) =>
            textAt(assignment, "principal", "principalId") !== id ||
            textAt(assignment, "roleId") === undefined
        ),
      names: {
        ...bySpaceId,
        can: rolesForAll,
        groups: groupNames(["body.principal.principalId"]),
        now: rolesNow,
        roles: rolesGiven,
      },
      said: ["id"],
      says: (call) => `Change who may do what in ${theSpace(call)}`,
    }),
    before: whatItIs((at, given) =>
      at.send({
        method: "GET",
        params: { space: idAt(given, "id") },
        path: `${at.v2}/spaces/{space}/role-assignments`,
        query: { limit: 250 },
      })
    ),
    mark: "sends",
    refusedFor: lacks("body", "has to say who gets which role"),
    why: "Gives or takes people's rights in the space.",
  },
};
