// A single service already has its logo on the suite. For a shared sign-in, identify
// each enabled service and the service asking for each input beside its name.
import { Tag } from "console-blocks/blocks/tag";

import { ConnectionLogo } from "./connection-logo.tsx";
import { accountTags, servicesOn } from "./look.ts";
import type { AccountRow, InputRow, SuiteRow } from "./suites.ts";

/** The fixed copy follows the default, but only a confirmed switch earns Active. */
export const AccountLabels = ({
  row,
  suite,
}: {
  row: AccountRow;
  suite: SuiteRow;
}) => {
  const { isDefault, labels } = accountTags(suite, row);
  if (row.delivers !== true && !isDefault && labels.length === 0) {
    return null;
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {(row.delivers === true || isDefault) && (
        <Tag tone="info">{row.delivers === true ? "Active" : "Default"}</Tag>
      )}
      {labels.map((label) => (
        <Tag key={label}>{label}</Tag>
      ))}
    </span>
  );
};

export const AccountServices = ({
  row,
  suite,
}: {
  row: AccountRow;
  suite: SuiteRow;
}) => {
  const on = servicesOn(suite, row);
  if (suite.services.length < 2 || on.length === 0) {
    return null;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {on.map((service) => (
        <span
          className="text-muted-foreground inline-flex items-center gap-1.5 text-sm"
          key={service.id}
        >
          <ConnectionLogo decorative service={service.id} size={16} />
          {service.name}
        </span>
      ))}
    </span>
  );
};

export const InputLabel = ({
  input,
  suite,
}: {
  input: InputRow;
  suite: SuiteRow;
}) => (
  <>
    {suite.services.length > 1 && (
      <ConnectionLogo decorative service={input.service} size={16} />
    )}
    <span className="min-w-0 text-sm font-medium">
      {input.label}
      {suite.services.length > 1 ? ` · ${input.serviceName}` : ""}
    </span>
  </>
);
