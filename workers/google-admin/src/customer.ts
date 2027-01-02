// The Workspace account itself: its primary domain, contact details and address.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customers
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  asks,
  Before,
  changesSomething,
  HANDS_BACK,
  now,
  showsWhole,
} from "./asks.ts";
import { updateCustomerLine } from "./lines/workspace.ts";
import {
  account,
  ask,
  DIRECTORY,
  Failure,
  MY_CUSTOMER,
  Phone,
  reads,
} from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { Address, asRead, replaced } from "./there.ts";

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
  title: "Show the organization's details",
  ...reads,
  description:
    "Reads the Workspace account the account administers: its id, primary domain, contact details and address.",
  error: Failure,
  id: "google-admin::customer::get",
  input: Schema.Struct({ account }),
  output: Customer,
});

export const updateCustomer = defineFunction({
  title: "Change the organization's details",
  ...asks(
    "google-admin::customer::update",
    `Changes the Workspace account's own details: its secondary contact address, where bills and Support's messages go and which Google may ask for to prove who runs the organization, its language, phone number or postal address. ${HANDS_BACK} The person reads every field whole, so change few in one call.`
  ),
  input: Schema.Struct({
    account,
    changes: Schema.Struct({
      alternateEmail: Schema.optionalKey(
        Address.annotate({
          description:
            "The secondary contact address. Google takes none of the Workspace's own domain.",
        })
      ),
      language: Schema.optionalKey(
        Schema.String.annotate({
          description: "An ISO 639-2 code, such as en.",
        })
      ),
      phoneNumber: Schema.optionalKey(Phone),
      postalAddress: Schema.optionalKey(
        PostalAddress.check(changesSomething((address) => address)).annotate({
          description:
            "The parts that change; Google wants countryCode in every address.",
        })
      ),
    }),
    contact_now: Schema.optionalKey(
      now(
        "The contact address, given when it changes: alternateEmail in google-admin::customer::get,"
      )
    ),
    domain_now: now(
      "The Workspace's primary domain: customerDomain in google-admin::customer::get,"
    ),
  }).check(
    showsWhole(updateCustomerLine),
    Schema.makeFilter(({ changes, contact_now }) =>
      (changes.alternateEmail === undefined) === (contact_now === undefined)
        ? true
        : "contact_now goes with changes.alternateEmail, and only with it"
    ),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...Customer.fields, before: Before }),
});
export const describeUpdateCustomer = describeContract(updateCustomer);

const PATH = `${DIRECTORY}/customers/${MY_CUSTOMER}`;

export const customer = serve(
  implement(getCustomer, (input) =>
    ask({ account: input.account, path: PATH }, Customer)
  ),
  implement(updateCustomer, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateCustomer);
      yield* takesAll(updateCustomer, input);
      const { raw } = yield* asRead(
        "organization",
        { account: input.account, path: PATH },
        Customer,
        ({ alternateEmail, customerDomain }) =>
          (customerDomain ?? null) === input.domain_now &&
          (input.contact_now === undefined ||
            (alternateEmail ?? null) === input.contact_now)
      );
      const updated = yield* ask(
        {
          account: input.account,
          body: input.changes,
          method: "PATCH",
          path: PATH,
        },
        Customer
      );
      return { ...updated, before: replaced(raw, Object.keys(input.changes)) };
    })
  ),
  describing(describeUpdateCustomer, updateCustomerLine)
);
