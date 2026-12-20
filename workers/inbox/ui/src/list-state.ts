import { InboxError } from "../../src/contracts.ts";

/** The empty view must say when a stock read failed instead of claiming the queue is clear. */
export const emptyStateFor = (stockAvailable: boolean, history: boolean) => {
  if (!stockAvailable) {
    return {
      description:
        "The stock harness could not be read, so more items may be waiting.",
      title: "List incomplete",
    };
  }
  if (history) {
    return {
      description: "Answers and expired questions will appear here.",
      title: "No saved outcomes",
    };
  }
  return {
    description: "Questions and held calls will appear here.",
    title: "All clear",
  };
};

/** A forbidden list read means this console connection cannot read the whole queue. */
export const errorStateFor = (error: Error | undefined) => {
  if (error instanceof InboxError && error.reason === "forbidden") {
    return {
      description:
        "This console connection does not have permission to read the queue.",
      title: "Inbox access denied",
    };
  }
  return {
    description: "Check that the Inbox worker is running, then try again.",
    title: "Couldn’t load the Inbox",
  };
};
