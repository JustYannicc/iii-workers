// The one control that reads again: for the whole page beside the pool's status, and in a panel
// whose own read failed.
export const Again = ({
  children = "Try again",
  onClick,
}: {
  children?: string;
  onClick: () => void;
}) => (
  <button className="gateway-ui-link" onClick={onClick} type="button">
    {children}
  </button>
);
