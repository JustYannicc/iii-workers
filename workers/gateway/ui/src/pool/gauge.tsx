export interface Dial {
  readonly percent: number;
  readonly reserve: number;
  readonly tone: "good" | "warn" | "short";
  /** Only a replay can count the extra accounts needed with no reserve. */
  readonly additionalAtZero?: number;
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
      <path
        className="pool-gauge-zone"
        data-zone="warn"
        d={arc}
        pathLength={100}
        strokeDasharray={`0 ${red} ${reserve} 100`}
      />
      <path
        className="pool-gauge-zone"
        data-zone="short"
        d={arc}
        pathLength={100}
        strokeDasharray={`${red} 100`}
      />
      {dial.additionalAtZero !== undefined &&
        ticks.map((count) => (
          <path
            key={count}
            className="pool-gauge-tick"
            transform={deficit(count)}
            d="M76 0v10"
          />
        ))}
      <path
        className="pool-gauge-notch"
        transform={position(dial.reserve)}
        d="M70 -5h12l-6 8z"
      />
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
    <svg viewBox="-6 -6 164 90" fill="none" data-tone={dial?.tone}>
      {dial ? (
        <Zones dial={dial} />
      ) : (
        <path className="pool-gauge-track" d={arc} />
      )}
    </svg>
  </div>
);

const valueText = ({ percent, reserve, tone, additionalAtZero }: Dial) => {
  if (additionalAtZero !== undefined && additionalAtZero > 0) {
    return `${additionalAtZero} more ${additionalAtZero === 1 ? "account" : "accounts"}`;
  }
  if (tone === "short") {
    return "Empty";
  }
  // Keep a sliver of quota distinct from empty or exactly at reserve.
  const rounded = Math.round(percent);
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
        aria-label={`${name} quota`}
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
  statusTone?: Dial["tone"] | undefined;
  details?: readonly GaugeDetail[];
  onOpen: (element: HTMLButtonElement) => void;
  link: string;
}) => (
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
    <strong className="pool-gauge-status" data-tone={statusTone ?? dial?.tone}>
      {status}
    </strong>
    <details className="pool-gauge-details pool-caption">
      <summary aria-label={`Details for ${name}`}>Details</summary>
      {details && (
        <dl>
          {details.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <button
        type="button"
        className="gateway-ui-link"
        aria-label={`${link} for ${name}`}
        onClick={(event) => {
          onOpen(event.currentTarget);
        }}
      >
        {link}
      </button>
    </details>
  </li>
);
