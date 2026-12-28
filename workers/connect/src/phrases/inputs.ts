// What inputs.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const inputsPhrases = {
  "inputs.marker-undeclared": "a marker names an input it does not declare",
  "inputs.not-that-path": "the input does not go to that path",
  "inputs.not-where-it-stands":
    "the input goes only at the places its description names in the body of a request to that path, not where it stands",
  "inputs.not-base64": "the input is not a file's bytes in base64",
  "inputs.too-large":
    "the input holds {{count}} bytes; the most it may hold is {{count2}}",
  "inputs.refused": "{{service}}: {{reason}}",
  "inputs.no-such-input": "it declares no such input",
  "inputs.not-given":
    "this needs something only the person can give, and it is not given for this account: they give it on the Connections page, under the account",
  "inputs.no-longer-alone":
    "the input is no longer connect's alone: the person gives it again on the Connections page, under the account",
  "inputs.for-whom-unsaid":
    "the input is for one person, and it is not said for whom",
  "inputs.for-nobody":
    "the input is not for one person, and it is said for whom",
  "inputs.for-whom-once":
    "an input that is for one person goes with one request (once), and is not always needed",
  "inputs.whom-id":
    "whom the input is for needs an id of 1 to {{count}} characters that a request's path can carry: no control characters or line breaks, and not . or .. alone",
  "inputs.whom-name":
    "whom the input is for needs a name of 1 to {{count}} characters on one line, with a letter or number and nothing that is not shown or turns the direction",
  "inputs.not-theirs":
    "the input is for one person, and the request is for another or does not say for whom where the input's description looks",
  "inputs.fill-whom":
    "an input that is for one person says at each path where the request names them (whom), and no other input does",
  "inputs.fill-whom-nowhere":
    "where a request names whom an input is for (whom) is a parameter of that path, such as user in /users/{user}; only for a path without any it is a place in the body, such as /primaryEmail, that the input does not fill",
  "inputs.not-given-for":
    "this needs something only the person can give, and it is not given for this one: ask for it first",
  "inputs.given-for-another":
    "this needs something only the person can give, and what they gave is for somebody else, for whom it waits an hour at most: ask once it is used, deleted or over",
  "inputs.not-as-read":
    "an input that goes with one request went with another one, was given again or was deleted just before. Try again",
  "inputs.taken-for-one":
    "this needs something only the person can give, and what they gave for this one is not there any more: another request took it, or it was deleted or given again just before. Ask for it again",
  "inputs.store-silent":
    "the secret store that keeps an input did not answer; try again shortly",
  "inputs.json-only":
    "that path hands back a secret connect keeps, so its answer comes back as JSON only",
  "inputs.api-only": "an input goes only to the service's API",
  "inputs.capture-not-json":
    "its answer to that path holds a secret connect keeps, and is not JSON: it is withheld",
  "inputs.capture-not-text":
    "its answer to that path holds a field it captures as something other than text, which connect cannot keep: it is withheld",
  "inputs.fill-not-own-path":
    "an input's path is not a path under api.base_url without {+name} or {name*}",
  "inputs.fill-twice": "an input names the same path twice",
  "inputs.fill-no-place": "an input names no place in a path's body it fills",
  "inputs.fill-bad-pointer":
    "an input's pointer is not a JSON pointer into the body, such as /password",
  "inputs.no-path": "an input names no path it may go to",
  "inputs.named-twice": "api.inputs names the same input twice",
  "inputs.name-too-long":
    "an input would be kept under a secret name longer than the {{count}} characters iii's console takes for some account names: give it, or the service, a shorter name",
  "inputs.max-bytes-text": "an input is text; max_bytes is for a file",
  "inputs.bad-capture":
    "api.captures keeps a field as an input, which must be a declared input, at a path, from a named field",
} as const satisfies Phrases<"inputs">;
