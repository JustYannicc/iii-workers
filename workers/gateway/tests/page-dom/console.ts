import type {
  ConfirmOptions,
  InputProps,
  SegmentedControlProps,
  StatusPanelProps,
} from "@iii-dev/console-ui";
import { createElement, useRef, useState } from "react";

// Controls supplied by the console import map in a real tab.
export {
  Badge,
  ShadcnButton,
  uiClasses,
} from "../../ui/fixtures/usage-host.tsx";
/** One button per option, as the console's: pressing one chooses it. */
export const SegmentedControl = ({
  onChange,
  options,
  value,
}: Pick<SegmentedControlProps, "onChange" | "options" | "value">) =>
  createElement(
    "div",
    { "data-value": value },
    options.map((option) =>
      createElement(
        "button",
        {
          key: option.value,
          onClick: () => {
            onChange(option.value);
          },
          type: "button",
        },
        option.label
      )
    )
  );
export const StatusPanel = ({
  action,
  detail,
  headline,
}: Pick<StatusPanelProps, "action" | "detail" | "headline">) =>
  createElement("div", null, headline, " ", detail, action);
export const PageShell = "section";
export const PageHeader = () => null;
export const PageMain = "main";
export const Input = ({ onChange, ...props }: InputProps) =>
  createElement("input", {
    ...props,
    onChange: (event) => {
      onChange(event.currentTarget.value);
    },
  });
export const Card = "section";
export const Button = "button";
export const StatusDot = "span";
export const LiveRegion = () => null;
export const Skeleton = "div";
/** The console's one confirmation: its words and its two buttons, without its look. */
export const useConfirm = () => {
  const [open, setOpen] = useState<ConfirmOptions>();
  const asked = useRef<(sure: boolean) => void>(undefined);
  const button = (sure: boolean, label: string) =>
    createElement(
      "button",
      {
        onClick: () => {
          asked.current?.(sure);
          setOpen(undefined);
        },
        type: "button",
      },
      label
    );
  return {
    confirm: async (question: ConfirmOptions) => {
      const answer = Promise.withResolvers<boolean>();
      // As in the console: a new question answers the one before it with no, and a button the newest.
      asked.current?.(false);
      asked.current = answer.resolve;
      setOpen(question);
      return await answer.promise;
    },
    dialog:
      open === undefined
        ? null
        : createElement(
            "div",
            { "aria-label": open.title, role: "alertdialog" },
            createElement("p", null, open.description),
            button(false, "Cancel"),
            button(true, open.confirmLabel ?? "Continue")
          ),
  };
};
