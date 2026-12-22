import type { ReactNode } from "react";

export interface Dial {
  readonly percent: number;
  readonly reserve: number;
  readonly tone: "good" | "warn" | "short";
}

const rotate = (percent: number) => `rotate(${1.8 * percent - 90} 76 76)`;
const arc = "M 12 76 A 64 64 0 0 1 140 76";

const Face = ({ dial }: { dial?: Dial | undefined }) => (
  <div aria-hidden="true" className="pool-gauge-face">
    {/* lint-allow no-inline-svg — the arcs and needle plot quota readings. */}
    <svg viewBox="0 0 152 92" fill="none" data-tone={dial?.tone}>
      {dial ? (
        <>
          <path
            className="pool-gauge-zone"
            data-zone="good"
            d={arc}
            pathLength={100}
            strokeDasharray={`0 ${dial.reserve} ${100 - dial.reserve} 100`}
          />
          <path
            className="pool-gauge-zone"
            data-zone="warn"
            d={arc}
            pathLength={100}
            strokeDasharray={`${dial.reserve} 100`}
          />
          {/* A cap one track width past zero. Shortfall has no percentage range. */}
          <path className="pool-gauge-zone" data-zone="short" d="M12 76v14" />
          <path
            className="pool-gauge-notch"
            transform={rotate(dial.reserve)}
            d="M72 1h8l-4 5z"
          />
          <g className="pool-gauge-needle" transform={rotate(dial.percent)}>
            <path d="M76 8l4 68h-8z" />
            <circle cx={76} cy={76} r={6} />
          </g>
        </>
      ) : (
        <path className="pool-gauge-track" d={arc} />
      )}
    </svg>
    {dial && (
      <div className="pool-gauge-scale pool-caption">
        <span>Empty</span>
        <span>Full</span>
      </div>
    )}
  </div>
);

// Avoid rounding a positive reading to empty or across the reserve.
const valueText = ({ percent, reserve }: Dial) => {
  const rounded = Math.round(percent);
  if (rounded === 0 && percent > 0) {
    return "<1%";
  }
  if (rounded === reserve && percent !== reserve) {
    return `${percent < reserve ? "<" : ">"}${reserve}%`;
  }
  return `${rounded}%`;
};

export const GaugeCard = ({
  name,
  dial,
  label,
  status,
  children,
  onOpen,
  link,
}: {
  name: string;
  label: string;
  children?: ReactNode;
  onOpen: (element: HTMLButtonElement) => void;
  link: string;
} & (
  | { dial: Dial; status: string }
  | { dial?: undefined; status?: undefined }
)) => (
  <li className="pool-gauge">
    <h3 className="pool-lab-title">{name}</h3>
    <Face dial={dial} />
    {dial && (
      <>
        <strong className="gateway-meter pool-gauge-value">
          <meter
            aria-label={`${name} remaining`}
            aria-valuetext={`${valueText(dial)} remaining. ${status}. ${label}.`}
            min={0}
            max={100}
            value={dial.percent}
          />
          <span aria-hidden="true">{valueText(dial)}</span>
        </strong>
        <strong className="pool-gauge-status" data-tone={dial.tone}>
          {status}
        </strong>
      </>
    )}
    <div>{label}</div>
    <div className="pool-caption">{children}</div>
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
  </li>
);
