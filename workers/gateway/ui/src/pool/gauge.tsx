import { useId } from "react";

import { wholeLeft } from "../format.ts";

export interface Dial {
  readonly percent: number;
  readonly reserve: number;
  readonly tone: "good" | "warn" | "short";
  /** Extra accounts needed with no reserve. Omit when unknown. */
  readonly additionalAtZero?: number;
  /** The count is a lower bound. */
  readonly atLeast?: boolean;
  readonly atMost?: boolean;
  /** The reading can be a little off either way. */
  readonly about?: boolean;
  /** Account count underlying this reading. No count means a continuous arc. */
  readonly accounts?: number;
}

const ticks = [1, 2, 3, 4];
const red = 25;
const zero = -90 + 1.8 * red;
const rotate = (angle: number) => `rotate(${angle} 76 76)`;
const quota = (percent: number) => (percent * (100 - red)) / 100;
const position = (percent: number) => rotate(zero + 1.8 * quota(percent));
const deficit = (count: number) =>
  rotate(zero - (1.8 * red * Math.min(count, ticks.length)) / ticks.length);
const arc = "M 12 76 A 64 64 0 0 1 140 76";

// Leave at least five pixels per section even on the narrowest two-column cards.
const groupSize = (accounts: number) =>
  accounts <= 24 ? 1 : 5 * Math.ceil(accounts / 120);

const Sections = ({ accounts }: { accounts: number }) => {
  const step = groupSize(accounts);
  const gaps = Array.from(
    { length: Math.ceil(accounts / step) - 1 },
    (_, index) => (index + 1) * step
  );
  return gaps.map((count) => (
    <path
      key={count}
      className="pool-gauge-gap"
      transform={position((100 * count) / accounts)}
      d="M76 4v16"
    />
  ));
};

const accountCount = (accounts: number) =>
  `${accounts} ${accounts === 1 ? "account" : "accounts"}`;

const Zones = ({ dial }: { dial: Dial }) => {
  const reserve = quota(dial.reserve);
  const short = dial.additionalAtZero ?? 0;
  return (
    <>
      <path
        className="pool-gauge-zone"
        data-zone="good"
        d={arc}
        pathLength={100}
        strokeDasharray={`0 ${red + reserve} ${100 - red - reserve} 100`}
      />
      {reserve > 0 && (
        <path
          className="pool-gauge-zone"
          data-zone="warn"
          d={arc}
          pathLength={100}
          strokeDasharray={`0 ${red} ${reserve} 100`}
        />
      )}
      <path
        className="pool-gauge-zone"
        data-zone="short"
        d={arc}
        pathLength={100}
        strokeDasharray={`${red} 100`}
      />
      {dial.accounts !== undefined && dial.accounts > 1 && (
        <Sections accounts={dial.accounts} />
      )}
      {dial.additionalAtZero !== undefined &&
        ticks.map((count) => (
          <path
            key={count}
            className="pool-gauge-tick"
            transform={deficit(count)}
            d="M76 0v10"
          />
        ))}
      {short > ticks.length && (
        <path className="pool-gauge-overflow" d="M5 78h14l-7 9z" />
      )}
      {reserve > 0 && (
        <path
          className="pool-gauge-notch"
          transform={position(dial.reserve)}
          d="M70 -5h12l-6 8z"
        />
      )}
      <g
        className="pool-gauge-needle"
        transform={short > 0 ? deficit(short) : position(dial.percent)}
      >
        <path d="M76 12l4 64h-8z" />
        <circle cx={76} cy={76} r={6} />
      </g>
    </>
  );
};

const Face = ({ dial }: { dial?: Dial | undefined }) => (
  <div aria-hidden="true" className="pool-gauge-face">
    {/* lint-allow no-inline-svg — the arcs and needle plot quota readings. */}
    <svg viewBox="-6 -6 164 95" fill="none" data-tone={dial?.tone}>
      {dial?.additionalAtZero !== undefined && (
        <title>
          Each red tick means one more account needed without a reserve. The
          arrow means more than four.
        </title>
      )}
      {dial ? (
        <Zones dial={dial} />
      ) : (
        <path className="pool-gauge-track" d={arc} />
      )}
    </svg>
  </div>
);

const valueText = ({
  percent,
  reserve,
  tone,
  about,
  additionalAtZero,
  atLeast,
  atMost,
}: Dial) => {
  if (additionalAtZero !== undefined && additionalAtZero > 0) {
    return `${atLeast === true ? "At least " : ""}${additionalAtZero} more ${additionalAtZero === 1 ? "account" : "accounts"}`;
  }
  if (atMost === true) {
    return `At most ${Math.ceil(percent)}%`;
  }
  if (about === true) {
    return `About ${Math.round(percent)}%`;
  }
  if (tone === "short") {
    return "Empty";
  }
  // Keep a sliver of quota distinct from empty or exactly at reserve.
  const rounded = wholeLeft(percent);
  if (rounded === 0 && percent > 0) {
    return "<1%";
  }
  if (rounded === reserve && percent !== reserve) {
    return `${percent < reserve ? "<" : ">"}${reserve}%`;
  }
  return `${rounded}%`;
};

const Reading = ({
  dial,
  name,
  status,
}: {
  dial: Dial;
  name: string;
  status: string;
}) => {
  const value = valueText(dial);
  const spoken = value.replace("<", "Less than ").replace(">", "More than ");
  return (
    <strong
      className="gateway-meter pool-gauge-value"
      data-short={dial.tone === "short"}
    >
      <meter
        aria-label={
          dial.accounts === undefined
            ? `${name} quota`
            : `${name} quota, ${accountCount(dial.accounts)}`
        }
        aria-valuetext={`${spoken}. ${status}`}
        min={0}
        max={100}
        value={dial.percent}
      />
      <span aria-hidden="true">{value}</span>
    </strong>
  );
};

export interface GaugeDetail {
  readonly label: string;
  readonly value: string;
  readonly change?: "gateway" | "watch";
}

export const GaugeCard = ({
  name,
  dial,
  status,
  statusTone,
  details,
  onOpen,
  link,
}: {
  name: string;
  dial?: Dial | undefined;
  status: string;
  statusTone?: Dial["tone"] | "neutral" | undefined;
  details?: readonly GaugeDetail[];
  onOpen: (element: HTMLButtonElement) => void;
  link: string;
}) => {
  const id = useId();
  return (
    <li className="pool-gauge">
      <h3 className="pool-lab-title">{name}</h3>
      <Face dial={dial} />
      {dial ? (
        <Reading dial={dial} name={name} status={status} />
      ) : (
        <strong className="pool-gauge-value" aria-hidden="true">
          —
        </strong>
      )}
      <strong
        className="pool-gauge-status"
        data-tone={statusTone ?? dial?.tone}
      >
        {status}
      </strong>
      <button
        type="button"
        className="gateway-ui-link pool-gauge-toggle"
        popoverTarget={id}
        aria-label={`Details for ${name}`}
      >
        Details
      </button>
      <div popover="auto" id={id} className="pool-gauge-details pool-caption">
        {(details !== undefined || dial?.accounts !== undefined) && (
          <dl>
            {dial?.accounts !== undefined && (
              <div>
                <dt>Pool</dt>
                <dd>
                  {accountCount(dial.accounts)}
                  {groupSize(dial.accounts) > 1 &&
                    ` · 1 section = ${groupSize(dial.accounts)}`}
                </dd>
              </div>
            )}
            {details?.map(({ label, value, change }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {value}
                  {change && (
                    <>
                      {" "}
                      <a
                        onClick={(event) => {
                          event.currentTarget
                            .closest<HTMLElement>("[popover]")
                            ?.hidePopover();
                        }}
                        className="gateway-ui-link"
                        href={
                          change === "gateway"
                            ? "#/configuration/workers/gateway/weeklyReservePercent"
                            : "#/configuration/workers/watch/reserve"
                        }
                        aria-label={`Change ${change === "gateway" ? "weekly reserve" : "capacity reserve"} for ${name}`}
                      >
                        Change
                      </a>
                    </>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <button
          type="button"
          className="gateway-ui-link"
          aria-label={`${link} for ${name}`}
          onClick={(event) => {
            event.currentTarget
              .closest<HTMLElement>("[popover]")
              ?.hidePopover?.();
            onOpen(event.currentTarget);
          }}
        >
          {link}
        </button>
      </div>
    </li>
  );
};
