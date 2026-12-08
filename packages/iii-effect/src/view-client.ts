/* oxlint-disable unicorn/consistent-function-scoping, promise/avoid-new -- this function is sent as its own source text, so everything it uses must be inside it, and postMessage answers have no promise of their own. */
// The script every view gets: `<worker>::ui-read` puts it at the top of the view's HTML, where it
// defines `iiiView()`. It speaks the MCP Apps protocol (2026-01-26) with the MCP host over
// postMessage. It is sent as its own source text (`installViewClient.toString()`), so its body
// must not refer to anything outside itself: no imports, no module-level names.

/**
 * What the MCP host says about itself at the handshake, `ui/initialize`'s result:
 * `protocolVersion`, `hostInfo`, `hostCapabilities` and `hostContext` (theme, styles, …).
 */
export type ViewHost = Readonly<Record<string, unknown>>;

/** What `iiiView()` gives a view. */
export interface View {
  /** The MCP host's answer to the handshake: its name, capabilities, theme and styles. */
  readonly host: ViewHost;
  /**
   * Runs with the function's input once the MCP host sends it (now, if it already has). Each `on…`
   * returns a function that stops the listener.
   */
  readonly onInput: (listener: (input: unknown) => void) => () => void;
  /** Runs with the function's output once the call finished (now, if it already has). */
  readonly onResult: (listener: (output: unknown) => void) => () => void;
  /** Runs with a message when the call failed or was cancelled (now, if it already has). */
  readonly onError: (listener: (message: string) => void) => () => void;
  /**
   * Call a function of the same app by its id, such as `greeter::shout`. Resolves with its output;
   * rejects with the failure's message. The MCP host decides whether the call is made at all.
   */
  readonly call: (functionId: string, input: unknown) => Promise<unknown>;
}

/** The part of the browser window the script uses. */
export interface ViewWindow {
  readonly parent: {
    readonly postMessage: (message: unknown, target: string) => void;
  };
  readonly addEventListener: (
    type: "message",
    listener: (event: {
      readonly source: unknown;
      readonly data: unknown;
    }) => void
  ) => void;
  readonly document: {
    readonly documentElement: {
      readonly dataset: Record<string, string | undefined>;
      readonly style: {
        readonly setProperty: (name: string, value: string) => void;
      };
      readonly getBoundingClientRect: () => { readonly height: number };
    };
  };
  readonly ResizeObserver?: new (onResize: () => void) => {
    readonly observe: (target: unknown) => void;
  };
  iiiView?: () => Promise<View>;
}

/** Define `iiiView()` on `win`. Sent to the view as source text; keep it self-contained. */
export const installViewClient = (win: ViewWindow): void => {
  const PROTOCOL = "2026-01-26";
  let connecting: Promise<View> | undefined;

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;
  const field = (value: unknown, key: string): unknown =>
    isRecord(value) ? value[key] : undefined;
  // A tool result's first text block.
  const textOf = (result: unknown): string | undefined => {
    const content = field(result, "content");
    const blocks: readonly unknown[] = Array.isArray(content) ? content : [];
    const block = blocks.find((item) => field(item, "type") === "text");
    const text: unknown = field(block, "text");
    return typeof text === "string" ? text : undefined;
  };
  // A tool result's value: its structured content, else its first text block read as JSON.
  const valueOf = (result: unknown): unknown => {
    const structured = field(result, "structuredContent");
    if (structured !== undefined) {
      return structured;
    }
    const text = textOf(result);
    if (text === undefined) {
      return undefined;
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };

  const connect = async (): Promise<View> => {
    let nextId = 1;
    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >();
    const inputs = new Set<(input: unknown) => void>();
    const results = new Set<(output: unknown) => void>();
    const errors = new Set<(message: string) => void>();
    const seen: {
      input?: { value: unknown };
      result?: { value: unknown };
      error?: string;
    } = {};

    const post = (message: Record<string, unknown>) => {
      win.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
    };
    const request = async (method: string, params: unknown) =>
      await new Promise<unknown>((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { reject, resolve });
        post({ id, method, params });
      });
    const applyContext = (context: unknown) => {
      const root = win.document.documentElement;
      const theme = field(context, "theme");
      if (theme === "light" || theme === "dark") {
        root.dataset.theme = theme;
      }
      const variables = field(field(context, "styles"), "variables");
      for (const [name, value] of Object.entries(
        isRecord(variables) ? variables : {}
      )) {
        if (typeof value === "string" && value !== "") {
          root.style.setProperty(name, value);
        }
      }
    };
    const fail = (message: string) => {
      seen.error = message;
      for (const listener of errors) {
        listener(message);
      }
    };

    const notifications: Record<string, (params: unknown) => void> = {
      "ui/notifications/host-context-changed": applyContext,
      "ui/notifications/tool-cancelled": (params) => {
        const reason = field(params, "reason");
        fail(typeof reason === "string" ? reason : "the call was cancelled");
      },
      "ui/notifications/tool-input": (params) => {
        const input = field(params, "arguments");
        seen.input = { value: input };
        for (const listener of inputs) {
          listener(input);
        }
      },
      "ui/notifications/tool-result": (params) => {
        if (field(params, "isError") === true) {
          fail(textOf(params) ?? "the call failed");
          return;
        }
        const output = valueOf(params);
        seen.result = { value: output };
        for (const listener of results) {
          listener(output);
        }
      },
    };

    win.addEventListener("message", (event) => {
      const message = event.data;
      if (event.source !== win.parent || field(message, "jsonrpc") !== "2.0") {
        return;
      }
      const id = field(message, "id");
      const method = field(message, "method");
      if (typeof method !== "string") {
        const waiting = typeof id === "number" ? pending.get(id) : undefined;
        if (waiting !== undefined && typeof id === "number") {
          pending.delete(id);
          const error = field(message, "error");
          if (error === undefined) {
            waiting.resolve(field(message, "result"));
          } else {
            const said = field(error, "message");
            waiting.reject(
              new Error(typeof said === "string" ? said : "refused")
            );
          }
        }
        return;
      }
      if (id !== undefined) {
        // Requests from the MCP host: a liveness check, and the notice that the view goes away.
        const known = method === "ping" || method === "ui/resource-teardown";
        post(
          known
            ? { id, result: {} }
            : { error: { code: -32_601, message: "Method not found" }, id }
        );
        return;
      }
      notifications[method]?.(field(message, "params"));
    });

    const call = async (functionId: string, input: unknown) => {
      // The door names each function's tool after its id, with `::` written `__`.
      const result = await request("tools/call", {
        arguments: input,
        name: functionId.replaceAll("::", "__"),
      });
      if (field(result, "isError") === true) {
        throw new Error(textOf(result) ?? "the call failed");
      }
      return valueOf(result);
    };

    const answer = await request("ui/initialize", {
      appCapabilities: { availableDisplayModes: ["inline"] },
      appInfo: { name: "iii-view", version: "1" },
      protocolVersion: PROTOCOL,
    });
    const host: ViewHost = isRecord(answer) ? answer : {};
    applyContext(host.hostContext);
    post({ method: "ui/notifications/initialized", params: {} });
    // Report the content's height when it changes, so the MCP host can size the frame to it.
    if (win.ResizeObserver !== undefined) {
      const root = win.document.documentElement;
      let reported = -1;
      new win.ResizeObserver(() => {
        const height = Math.ceil(root.getBoundingClientRect().height);
        if (height !== reported) {
          reported = height;
          post({ method: "ui/notifications/size-changed", params: { height } });
        }
      }).observe(root);
    }
    return {
      call,
      host,
      onError: (listener) => {
        errors.add(listener);
        if (seen.error !== undefined) {
          listener(seen.error);
        }
        return () => {
          errors.delete(listener);
        };
      },
      onInput: (listener) => {
        inputs.add(listener);
        if (seen.input !== undefined) {
          listener(seen.input.value);
        }
        return () => {
          inputs.delete(listener);
        };
      },
      onResult: (listener) => {
        results.add(listener);
        if (seen.result !== undefined) {
          listener(seen.result.value);
        }
        return () => {
          results.delete(listener);
        };
      },
    };
  };

  win.iiiView = async () => {
    // One connection; a handshake the MCP host refused may be tried again.
    connecting ??= connect();
    try {
      return await connecting;
    } catch (error) {
      connecting = undefined;
      throw error;
    }
  };
};
