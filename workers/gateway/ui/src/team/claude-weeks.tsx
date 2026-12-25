import type {
  WeekGroup,
  WeekReport,
  WeekReset,
} from "health-contract/claude-weeks";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { plural, whenText } from "../format.ts";
import { readerFormat } from "../pool/moments.ts";
import type { DisplayFormat } from "../pool/moments.ts";
import { Again } from "./again.tsx";
import { weeks } from "./claude-weeks-state.ts";
import type { Panel } from "./fresh-read.ts";
import { claudeWeeks } from "./panels-state.ts";

const family = {
  opus: "Opus",
  sonnet: "Sonnet",
  both: "Opus and Sonnet",
  fable: "Fable",
  opus_fable: "Opus and Fable",
  sonnet_fable: "Sonnet and Fable",
  all: "Opus, Sonnet and Fable",
};
const option: Record<WeekGroup["alternative"], string> = {
  opus: "Opus may still work as a last resort.",
  sonnet: "Sonnet may still work as a last resort.",
  other: "Other configured Claude models may still work as a last resort.",
  opus_other:
    "Opus and other configured models may still work as a last resort.",
  sonnet_other:
    "Sonnet and other configured models may still work as a last resort.",
  none: "No configured model can use this quota.",
  shared:
    "A shared subscription can’t serve any model while a family limit is exhausted.",
  common: "A limit that applies to every model is also exhausted.",
  unknown: "We can’t tell which models can still run.",
};

const resetText = (reset: WeekReset, display: DisplayFormat) => {
  const name = family[reset.family];
  const accounts = plural(reset.accounts, "account", "accounts");
  return reset.at === null
    ? `${name} reset time is unknown for ${accounts}.`
    : `${name} resets ${whenText(reset.at, display)} for ${accounts}.`;
};

export const WeeksSummary = ({
  panel,
  onRetry,
  display = readerFormat,
}: {
  panel: Panel<WeekReport>;
  onRetry: () => void;
  display?: DisplayFormat;
}) => {
  if (panel.kind === "unavailable" || panel.kind === "reading") {
    return null;
  }
  const report = panel.kind === "shown" ? panel.value : null;
  return (
    <section
      className="gateway-ui-section"
      aria-label="Latest Claude limits"
      data-gateway-team="weeks"
    >
      <div className="gateway-ui-section-head">
        <h2>Latest Claude limits</h2>
        {!report && <Again onClick={onRetry} />}
        {report && report.groups.length === 0 && !report.incomplete && (
          <span className="pool-caption">
            No exhausted Claude family weeks in the latest reading.
          </span>
        )}
      </div>
      {!report && (
        <p role="alert">
          Claude weekly limits are unavailable. Reset times are unknown.
        </p>
      )}
      {report?.incomplete === true && (
        <p>
          Some accounts lack a current reading. Their reset times are unknown.
        </p>
      )}
      {report && report.groups.length > 0 && (
        <>
          <ul className="gateway-ui-account-list">
            {report.groups.map((group) => (
              <li
                className="gateway-ui-account"
                key={`${group.blocked}-${group.alternative}`}
              >
                {plural(group.accounts, "account is", "accounts are")} out of{" "}
                {family[group.blocked]} for the week.{" "}
                {option[group.alternative]}
              </li>
            ))}
          </ul>
          {report.resets.map((reset) => (
            <p className="pool-caption" key={`${reset.family}-${reset.at}`}>
              {resetText(reset, display)}
            </p>
          ))}
          <details className="pool-caption-pretty">
            <summary>How sure is this?</summary>
            These balances include settled charges. The provider may still
            refuse a last resort.
          </details>
        </>
      )}
    </section>
  );
};

export const WeeksPanel = () => {
  const panel = useAtomValue(weeks);
  const retry = useAtomSet(claudeWeeks.retry);
  return (
    <WeeksSummary
      panel={panel}
      onRetry={() => {
        retry(undefined);
      }}
    />
  );
};
