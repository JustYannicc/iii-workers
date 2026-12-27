// The lines a person would approve for what an action does in the assistant itself: the conversation
// by its title, what is sent or lost, and for whom. An id says nothing to a person and is in the call.
import {
  approvalLine,
  cutName,
  cutSized,
  exact,
  line,
} from "person-approval/line";

import { DEFAULT_SOURCE } from "./history.ts";

interface InAssistant {
  readonly source?: string | undefined;
}
interface OnConversation extends InAssistant {
  readonly title: string;
}

const sourceOf = ({ source = DEFAULT_SOURCE }: InAssistant) => exact(source);
const chatOf = (input: OnConversation) =>
  line`the conversation ${cutName(input.title)} in ${sourceOf(input)}`;

export const continueLine = (
  input: OnConversation & { readonly message: string }
) =>
  approvalLine(
    line`Send ${cutSized(input.message)} as you in ${chatOf(input)}`
  );

export const moveLine = (
  input: OnConversation & { readonly project: string }
) =>
  approvalLine(
    line`Move ${chatOf(input)} into the project ${exact(input.project)}, where whoever shares it can read it`
  );

export const deleteLine = (input: OnConversation) =>
  approvalLine(line`Delete ${chatOf(input)} for good, and its shared link`);

export const shareLine = (input: OnConversation) =>
  approvalLine(
    line`Make a link to ${chatOf(input)} that anyone holding it can open`
  );

export const unshareLine = (input: OnConversation) =>
  approvalLine(
    line`Stop the shared link of ${chatOf(input)} for everyone who has it`
  );

export const deleteAllLine = (input: InAssistant) =>
  approvalLine(
    line`Delete every conversation in ${sourceOf(input)} for good, and every shared link`
  );
