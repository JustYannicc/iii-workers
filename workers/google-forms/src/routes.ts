// The handlers of the capabilities that wait for another route: each fails with
// NeedsAnotherRoute, naming what is missing and the route planned for it. When a route is built,
// its contract stays and only its handler here changes; one that shows others something then says
// in its line everything it is given, as the functions that ask today do.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  createFileUpload,
  deleteResponses,
  describeCreateFileUpload,
  describeDeleteResponses,
  describeLinkSheet,
  describeSendForm,
  describeSetClosedMessage,
  describeSetResponseOptions,
  describeSetTheme,
  describeSetValidation,
  linkSheet,
  NeedsAnotherRoute,
  PLANNED,
  sendForm,
  setClosedMessage,
  setEmailNotifications,
  setResponseOptions,
  setTheme,
  setValidation,
  shortLink,
} from "./contracts.ts";
import { plannedLine } from "./form-lines.ts";
import { describing } from "./takes.ts";

/** Why a function refuses, by its id. */
const planned = ({ id }: { readonly id: string }) =>
  new NeedsAnotherRoute(
    PLANNED.get(id) ?? { capability: id, route: "none named" }
  );

/** A read has nothing to say it refuses with but its failure. */
const shortLinkLive = implement(shortLink, () =>
  Effect.gen(function* refused() {
    (yield* EvlogLogger).set({ "google-forms": { planned: shortLink.id } });
    return yield* planned(shortLink);
  })
);

/** Every refusing function, served beside the others. */
export const routesLive = [
  implement(
    createFileUpload,
    refusing(createFileUpload, () => planned(createFileUpload))
  ),
  implement(
    setValidation,
    refusing(setValidation, () => planned(setValidation))
  ),
  implement(
    setTheme,
    refusing(setTheme, () => planned(setTheme))
  ),
  implement(
    setResponseOptions,
    refusing(setResponseOptions, () => planned(setResponseOptions))
  ),
  implement(
    setClosedMessage,
    refusing(setClosedMessage, () => planned(setClosedMessage))
  ),
  implement(
    deleteResponses,
    refusing(deleteResponses, () => planned(deleteResponses))
  ),
  implement(
    linkSheet,
    refusing(linkSheet, () => planned(linkSheet))
  ),
  implement(
    sendForm,
    refusing(sendForm, () => planned(sendForm))
  ),
  implement(
    setEmailNotifications,
    refusing(setEmailNotifications, () => planned(setEmailNotifications))
  ),
  shortLinkLive,
] as const;

/** What the person reads of each, and that nothing would come of a yes. */
export const plannedLines = [
  describing(
    describeCreateFileUpload,
    plannedLine("Add a question that takes files to a form")
  ),
  describing(
    describeSetValidation,
    plannedLine("Set the rule an answer must meet")
  ),
  describing(
    describeSetTheme,
    plannedLine("Set a form's colours, fonts and header image")
  ),
  describing(
    describeSetResponseOptions,
    plannedLine("Set how people answer a form and what they see after")
  ),
  describing(
    describeSetClosedMessage,
    plannedLine("Set what people read on a closed form")
  ),
  describing(
    describeDeleteResponses,
    plannedLine("Delete answers to a form for good")
  ),
  describing(
    describeLinkSheet,
    plannedLine("Choose the Google Sheet a form's answers go to")
  ),
  describing(describeSendForm, plannedLine("Email a form to people")),
] as const;
