// The validation boundary: an Effect Schema, as a Standard Schema (Schema.toStandardSchemaV1),
// handed to react-hook-form's standard-schema resolver, the pairing shadcn's form docs use. The
// form gets Effect's issues on the right fields, and the decoded value on submit.
import assert from "node:assert/strict";
import { test } from "node:test";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Schema } from "effect";
import { useForm } from "react-hook-form";
import type { FieldErrors, UseFormReturn } from "react-hook-form";

import { cleanup, render, settle } from "./dom.tsx";

const Account = Schema.Struct({
  age: Schema.FiniteFromString,
  name: Schema.NonEmptyString,
});
type Form = UseFormReturn<typeof Account.Encoded, unknown, typeof Account.Type>;

await test("an Effect Schema validates a react-hook-form form through the standard-schema resolver", async () => {
  let form: Form | undefined;
  const Page = () => {
    form = useForm({
      defaultValues: { age: "thirty-six", name: "" },
      resolver: standardSchemaResolver(Schema.toStandardSchemaV1(Account)),
    });
    return (
      <form>
        <input {...form.register("name")} />
        <input {...form.register("age")} />
      </form>
    );
  };
  await render(<Page />);
  assert.ok(form);
  const { handleSubmit, setValue } = form;

  const submitted: (typeof Account.Type)[] = [];
  const refused: FieldErrors<typeof Account.Encoded>[] = [];
  const submit = handleSubmit(
    (value) => {
      submitted.push(value);
    },
    (errors) => {
      refused.push(errors);
    }
  );
  await settle(submit);
  assert.deepEqual(submitted, []);
  const [errors] = refused;
  assert.equal(
    errors?.name?.message,
    "Expected a value with a length of at least 1"
  );
  assert.equal(errors.age?.message, "Expected a finite number");

  await settle(() => {
    setValue("name", "Ada");
    setValue("age", "36");
  });
  await settle(submit);
  // The decoded value: the age arrives as a number, as the Schema's Type says.
  assert.deepEqual(submitted, [{ age: 36, name: "Ada" }]);
  await cleanup();
});
