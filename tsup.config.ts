import { defineConfig } from "tsup";

export default defineConfig([
  // npm: ES modules; modern-screenshot stays a dependency.
  {
    entry: {
      index: "src/index.ts",
      server: "src/server.ts",
      next: "src/next.ts",
      relay: "src/relay.ts",
      s3: "src/s3.ts", // @aws-sdk/client-s3, pg, mysql2, mongodb stay optional peer dependencies
      postgres: "src/postgres.ts",
      mysql: "src/mysql.ts",
      mongodb: "src/mongodb.ts",
    },
    format: ["esm"],
    target: "es2022",
    clean: true,
    sourcemap: true,
  },
  // `npx feedback-widget init`
  {
    entry: { cli: "src/cli.ts" },
    format: ["esm"],
    target: "node18",
    platform: "node",
    banner: { js: "#!/usr/bin/env node" },
  },
  // React wrapper: a client component for frameworks with server rendering.
  {
    entry: { react: "src/react.tsx" },
    format: ["esm"],
    target: "es2022",
    sourcemap: true,
    external: ["react", "./index.js"],
    banner: { js: '"use client";' },
  },
  // One <script> tag: everything bundled, starts itself from data-* attributes.
  {
    entry: { "feedback-widget": "src/script.ts" },
    format: ["iife"],
    outExtension: () => ({ js: ".iife.js" }),
    target: "es2020",
    globalName: "FeedbackWidget",
    minify: true,
    sourcemap: true,
    platform: "browser",
  },
]);
