// The site an OAuth app and its accounts belong to: picked from the known ones or typed, and checked
// before anything is sent.
import { FieldError } from "console-blocks/ui/field";
import { useId } from "react";

import { SiteChoice } from "../site-choice.tsx";
import { whyNotSite } from "../site.ts";
import type { Mutable } from "../suites.ts";
import type { Asked } from "./service.ts";

/** Why it cannot be a site of the service, if it cannot. */
export const whyNotSiteOf = (
  { example, kind, label }: Asked,
  site: string
): string | undefined => {
  const asks: Mutable<Parameters<typeof whyNotSite>[0]> = { name: label };
  if (example !== undefined) {
    asks.example = example;
  }
  if (kind !== undefined) {
    asks.kind = kind;
  }
  return whyNotSite(asks, site.trim().toLowerCase(), "")?.message;
};

export const SiteField = ({
  asked,
  onChange,
  problem,
  value,
}: {
  readonly asked: Asked;
  readonly onChange: (site: string) => void;
  readonly problem: string | undefined;
  readonly value: string;
}) => {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <SiteChoice
        describedBy={`${id}-problem`}
        id={id}
        invalid={problem !== undefined}
        label={asked.label}
        onChange={onChange}
        options={asked.options}
        placeholder={asked.example}
        value={value}
      />
      {problem !== undefined && (
        <FieldError id={`${id}-problem`}>{problem}</FieldError>
      )}
    </div>
  );
};
