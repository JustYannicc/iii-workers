import { useId } from "react";

import type { Drawing, Gradient, Ink } from "./drawing.ts";

const paint = (gradient: Gradient, prefix: string) => {
  const Tag = gradient.kind;
  return (
    <Tag
      {...gradient.coordinates}
      gradientTransform={gradient.gradientTransform}
      gradientUnits={gradient.gradientUnits}
      href={
        gradient.parent === undefined
          ? undefined
          : `#${prefix}-${gradient.parent}`
      }
      id={`${prefix}-${gradient.id}`}
      key={gradient.id}
      spreadMethod={gradient.spreadMethod}
    >
      {gradient.stops.map(({ hex, offset, opacity }) => (
        <stop
          key={`${hex}-${offset}-${opacity}`}
          offset={offset}
          stopColor={`#${hex}`}
          stopOpacity={opacity}
        />
      ))}
    </Tag>
  );
};

// Only the fixed blur radii selected by the generator can become effects.
// Give highlights room to fade before the silhouette clips them.
export const Paint = ({
  drawing,
  tint,
}: {
  readonly drawing: Drawing;
  readonly tint: boolean;
}) => {
  const prefix = useId();
  const { clip, gradients } = drawing;
  const inks = [drawing, ...(drawing.layers ?? [])];
  const blurs = new Set(
    [...inks.map(({ blur }) => blur), clip?.blur].filter(
      (blur) => blur !== undefined
    )
  );
  const filter = (blur?: number) =>
    blur === undefined ? undefined : `url(#${prefix}-blur-${blur})`;
  const layer = (ink: Ink) => {
    const fill = tint ? "currentColor" : `#${ink.hex}`;
    const colour =
      ink.gradient === undefined
        ? fill
        : `url(#${prefix}-paint-${ink.gradient})`;
    return (
      <path
        d={ink.path}
        fill={ink.strokeWidth === undefined ? colour : "none"}
        fillRule={ink.evenOdd === true ? "evenodd" : undefined}
        filter={filter(ink.blur)}
        key={`${ink.path}-${ink.gradient ?? ink.hex}`}
        opacity={ink.opacity}
        stroke={ink.strokeWidth === undefined ? undefined : colour}
        strokeLinecap={ink.strokeWidth === undefined ? undefined : "round"}
        strokeWidth={ink.strokeWidth}
        transform={ink.transform}
      />
    );
  };
  return (
    <>
      {gradients || clip || blurs.size > 0 ? (
        <defs>
          {gradients?.map((gradient) => paint(gradient, `${prefix}-paint`))}
          {clip ? (
            <clipPath id={`${prefix}-clip`}>
              <path d={clip.path} />
            </clipPath>
          ) : null}
          {[...blurs].map((blur) => (
            <filter
              colorInterpolationFilters="sRGB"
              height="200%"
              id={`${prefix}-blur-${blur}`}
              key={blur}
              width="200%"
              x="-50%"
              y="-50%"
            >
              <feGaussianBlur stdDeviation={blur} />
            </filter>
          ))}
        </defs>
      ) : null}
      {clip ? (
        <>
          {inks.slice(0, clip.start).map(layer)}
          <g
            clipPath={`url(#${prefix}-clip)`}
            filter={filter(clip.blur)}
            transform={clip.transform}
          >
            {inks.slice(clip.start, clip.start + clip.count).map(layer)}
          </g>
          {inks.slice(clip.start + clip.count).map(layer)}
        </>
      ) : (
        inks.map(layer)
      )}
    </>
  );
};
