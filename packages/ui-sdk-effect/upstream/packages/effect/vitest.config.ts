import { defineConfig } from "vitest/config"

// Two projects: the DOM tests mount components in happy-dom, and the SSR
// tests render them to HTML in Node, as a server would.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "dom",
          environment: "happy-dom",
          setupFiles: ["test/setup.ts"],
          include: ["test/**/*.test.ts"],
          exclude: ["test/**/*-ssr.test.ts"],
        },
      },
      {
        test: {
          name: "ssr",
          environment: "node",
          include: ["test/**/*-ssr.test.ts"],
        },
      },
    ],
  },
})
