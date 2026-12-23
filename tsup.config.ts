import { defineConfig } from "tsup";

export default defineConfig([
  // npm: ES modules; modern-screenshot stays a dependency.
  {
    entry: { index: "src/index.ts", server: "src/server.ts" },
    format: ["esm"],
    target: "es2022",
    clean: true,
    sourcemap: true,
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
