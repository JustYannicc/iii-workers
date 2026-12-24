// The Workspace account itself: its primary domain, contact details and address.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers
import { Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing } from "person-approval";
import { describeContract } from "person-approval/contract";

import { administers, never } from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import {
  account,
  ask,
  DIRECTORY,
  Failure,
  MY_CUSTOMER,
  reads,
} from "./shared.ts";
import { describing } from "./takes.ts";

const PostalAddress = Schema.Struct({
  addressLine1: Schema.optionalKey(Schema.String),
  addressLine2: Schema.optionalKey(Schema.String),
  addressLine3: Schema.optionalKey(Schema.String),
  contactName: Schema.optionalKey(Schema.String),
  countryCode: Schema.optionalKey(Schema.String),
  locality: Schema.optionalKey(Schema.String),
  organizationName: Schema.optionalKey(Schema.String),
  postalCode: Schema.optionalKey(Schema.String),
  region: Schema.optionalKey(Schema.String),
});

export const Customer = Schema.Struct({
  alternateEmail: Schema.optionalKey(Schema.String),
  customerCreationTime: Schema.optionalKey(Schema.String),
  customerDomain: Schema.optionalKey(Schema.String),
  id: Schema.String,
  language: Schema.optionalKey(Schema.String),
  phoneNumber: Schema.optionalKey(Schema.String),
  postalAddress: Schema.optionalKey(PostalAddress),
});

export const getCustomer = defineFunction({
  ...reads,
  description:
    "Reads the Workspace account the account administers: its id, primary domain, contact details and address.",
  error: Failure,
  id: "google-admin::customer::get",
  input: Schema.Struct({ account }),
  output: Customer,
});

export const updateCustomer = defineFunction({
  ...administers("google-admin::customer::update", {
    capability:
      "how Google reaches the organization, and its language and address",
    does: "Changes the Workspace account's secondary contact address, language, phone number or postal address.",
    instead: "Account > Account settings > Profile",
  }),
  input: Schema.Struct({
    account,
    changes: Schema.Struct({
      alternateEmail: Schema.optionalKey(Schema.String),
      language: Schema.optionalKey(
        Schema.String.annotate({
          description: "An ISO 639-2 code, such as en.",
        })
      ),
      phoneNumber: Schema.optionalKey(
        Schema.String.annotate({ description: "In E.164 form." })
      ),
      postalAddress: Schema.optionalKey(PostalAddress),
    }),
  }),
  output: Customer,
});
export const describeUpdateCustomer = describeContract(updateCustomer);

const PATH = `${DIRECTORY}/customers/${MY_CUSTOMER}`;

export const customer = serve(
  implement(getCustomer, (input) =>
    ask({ account: input.account, path: PATH }, Customer)
  ),
  implement(
    updateCustomer,
    refusing(updateCustomer, () => never(updateCustomer))
  ),
  describing(
    describeUpdateCustomer,
    refusedLine("Change the organization's own contact details")
  )
);
