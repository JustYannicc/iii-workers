import { InboxError } from "../../src/contracts.ts";

/** The empty view must say when a stock read failed instead of claiming the queue is clear. */
export const emptyStateFor = (
  stockAvailable: boolean,
  history: boolean,
  onlyChats = false
) => {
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
    title: onlyChats ? "Nothing waits in chats" : "All clear",
  };
};

/**
 * A forbidden list read means this console connection was not granted the whole queue. Where a
 * connection's name is new each time, none can be, so the person is told where to go instead.
 */
export const errorStateFor = (error: Error | undefined) => {
  if (error instanceof InboxError && error.reason === "forbidden") {
    return {
      description:
        "Here Inbox can’t tell you from an agent, so it shows nothing. Allow or deny a waiting call on the approvals page on your phone, or from your terminal. Answer a question in its chat.",
      title: "Not shown in the console",
    };
  }
  return {
    description: "Check that the Inbox worker is running, then try again.",
    title: "Couldn’t load the Inbox",
  };
};
