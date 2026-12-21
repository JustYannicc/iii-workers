import type { ReactNode } from "react";

export interface Dial {
  readonly percent: number;
  readonly reserve?: number;
  readonly tone: "good" | "warn" | "short" | "plain";
}

const rotation = (percent: number) => ({
  transform: `rotate(${1.8 * percent - 90}deg)`,
});

const Face = ({ dial }: { dial?: Dial | undefined }) => (
  <div aria-hidden="true" className="pool-gauge-face" data-tone={dial?.tone}>
    <div
      className="pool-gauge-track"
      style={
        dial
          ? {
              backgroundImage: `conic-gradient(from -90deg at 50% 100%, currentColor ${dial.percent * 1.8}deg, transparent 0)`,
            }
          : undefined
      }
    />
    {dial?.reserve !== undefined && (
      <span className="pool-gauge-notch" style={rotation(dial.reserve)} />
    )}
    {dial && (
      <span className="pool-gauge-needle" style={rotation(dial.percent)} />
    )}
  </div>
);

export const GaugeCard = ({
  name,
  dial,
  label,
  children,
  onOpen,
  link,
}: {
  name: string;
  dial?: Dial | undefined;
  label: string;
  children?: ReactNode;
  onOpen: (element: HTMLButtonElement) => void;
  link: string;
}) => (
  <li className="pool-gauge">
    <h3 className="pool-lab-title">{name}</h3>
    <Face dial={dial} />
    {dial && (
      <strong className="gateway-meter pool-gauge-value">
        <meter
          aria-label={`${name} remaining`}
          min={0}
          max={100}
          value={dial.percent}
        />
        <span aria-hidden="true">{dial.percent}%</span>
      </strong>
    )}
    <strong className="pool-gauge-label" data-tone={dial?.tone}>
      {label}
    </strong>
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
