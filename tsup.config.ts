import { defineConfig } from "tsup";
import { fileURLToPath } from "url";
import path from "path";
import type { Plugin } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sharedDist = path.resolve(__dirname, "packages/shared/dist/index.js");
const coreDist = path.resolve(__dirname, "packages/core/dist/index.js");
const agentsDist = path.resolve(__dirname, "packages/agents/dist/index.js");
const workspacesDist = path.resolve(__dirname, "packages/workspaces/dist/index.js");
const workspaceCatalogDist = path.resolve(__dirname, "packages/workspace-catalog/dist/index.js");
const patrolDist = path.resolve(__dirname, "packages/patrol/dist/index.js");
const webDist = path.resolve(__dirname, "packages/web/dist/index.js");

// Resolve @squadrant/* directly to their dist outputs, bypassing the global
// Yarn PnP manifest which would otherwise intercept and block inlining.
const inlinePackagesPlugin: Plugin = {
  name: "inline-cockpit-packages",
  setup(build) {
    build.onResolve({ filter: /^@squadrant\/shared$/ }, () => ({
      path: sharedDist,
    }));
    build.onResolve({ filter: /^@squadrant\/core$/ }, () => ({
      path: coreDist,
    }));
    build.onResolve({ filter: /^@squadrant\/agents$/ }, () => ({
      path: agentsDist,
    }));
    build.onResolve({ filter: /^@squadrant\/workspaces$/ }, () => ({
      path: workspacesDist,
    }));
    build.onResolve({ filter: /^@squadrant\/patrol$/ }, () => ({
      path: patrolDist,
    }));
    build.onResolve({ filter: /^@squadrant\/web$/ }, () => ({
      path: webDist,
    }));
    build.onResolve({ filter: /^@squadrant\/workspace-catalog$/ }, () => ({
      path: workspaceCatalogDist,
    }));
  },
};

const common = {
  format: "esm",
  platform: "node",
  target: "node24",
  bundle: true,
  splitting: false,        // keep independent self-contained bundles
  sourcemap: true,
  dts: false,              // bin/daemon don't ship types; faster build
  esbuildPlugins: [inlinePackagesPlugin],
} as const;

const createRequireBanner = { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' };

// The hook code lives in the command modules, which also build their commander commands. No hook calls those, so these
// two can be left out when nothing that is used needs them.
// The same is true of every module of our packages: each of them only declares things, so a part nobody uses (the
// dashboard pages, for one) stays out.
const unusedIsDropped: Plugin = {
  name: "unused-is-dropped",
  setup(build) {
    build.onResolve({ filter: /^(commander|chalk|@squadrant\/.*|\.\.?\/.*)$/ }, async (a) => {
      if (a.pluginData === "seen") return undefined;
      const ours = a.path.startsWith("@squadrant/")
        || (a.path.startsWith(".") && /[\\/]packages[\\/][^\\/]+[\\/]dist([\\/]|$)/.test(a.resolveDir));
      if (!ours && a.path !== "commander" && a.path !== "chalk") return undefined;
      const inline = /^@squadrant\/([\w-]+)$/.exec(a.path);
      if (inline) return { path: path.resolve(__dirname, "packages", inline[1], "dist/index.js"), sideEffects: false };
      const r = await build.resolve(a.path, { kind: a.kind, resolveDir: a.resolveDir, pluginData: "seen" });
      return { ...r, sideEffects: false };
    });
  },
};

export default defineConfig([{
  ...common,
  entry: {
    index: "packages/cli/src/index.ts",            // -> dist/index.js  (cockpit bin)
    squadrantd: "packages/cli/src/squadrantd.ts", // -> dist/squadrantd.js (launchd daemon)
    "reactor-github": "packages/cli/src/reactor-github.ts", // -> dist/reactor-github.js (reactor source process)
  },
  // All configs build at once into dist/: this one cleans it, and leaves what the others write.
  clean: ["!patrol.js", "!patrol.js.map", "!hook.js", "!hook.js.map"],
  // npm deps stay external (commander, chalk, etc.); @squadrant/* are inlined
  // via inlinePackagesPlugin which resolves them to their dist outputs.
  noExternal: ["@squadrant/shared", "@squadrant/core", "@squadrant/agents", "@squadrant/workspaces", "@squadrant/web", "@squadrant/workspace-catalog", "@squadrant/patrol"],
  // src/index.ts already has #!/usr/bin/env node; tsup preserves it. No banner needed.
}, {
  ...common,
  // -> dist/patrol.js (Patrol's run, started by launchd). launchd runs a copy of it outside the package, where no
  // npm package is beside it: everything goes in, and the CommonJS ones among them need a `require`.
  entry: { patrol: "packages/cli/src/patrol.ts" },
  noExternal: [/.*/],
  banner: createRequireBanner,
}, {
  ...common,
  // -> dist/hook.js (every Claude hook). One file with everything inside, so that a hook loads little.
  entry: { hook: "packages/cli/src/hook.ts" },
  noExternal: [/.*/],
  banner: createRequireBanner,
  esbuildPlugins: [unusedIsDropped],
  esbuildOptions(o) {
    // Without "module" first, jsonc-parser comes in as UMD and fails at run time: Cannot find module './impl/format'.
    o.mainFields = ["module", "main"];
  },
}]);
