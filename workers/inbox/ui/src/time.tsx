const dateText = (milliseconds: number) => {
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime())
    ? "Unknown time"
    : date.toLocaleString(undefined, {
        dateStyle: "medium",
        hourCycle: "h23",
        timeStyle: "short",
      });
};

export const Time = ({
  label,
  value,
}: {
  readonly label: string;
  readonly value: number;
}) => {
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime());
  return (
    <span>
      {label}{" "}
      <time dateTime={valid ? date.toISOString() : undefined}>
        {dateText(value)}
      </time>
    </span>
  );
};
