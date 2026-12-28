// `squadrant update --develop` (#1373): build the newest develop on this machine and pack it like a
// release. It works in a clone of its own, never in a checkout of the operator, and installs nothing.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO = "https://github.com/tu11aa/squadrant.git";

/** Runs argv, returns stdout. Throws on non-zero exit. */
export type BuildExec = (argv: string[], opts?: { cwd?: string; env?: Record<string, string> }) => string;

export interface DevelopBuilder {
  /** The newest commit on develop. */
  newest(): string;
  /** Builds, tries and packs that commit. Returns its version; the file is `tarball(version)`. */
  build(commit: string): string;
  /** Packs the installed copy, so that it can be put back without a network. Call it after `build`. */
  packInstalled(version: string): string;
  tarball(version: string): string;
}

export const shortCommit = (commit: string): string => commit.slice(0, 8);

/** The `g` keeps a commit of digits only a valid semver identifier (no leading zero). */
export const developVersion = (base: string, commit: string): string => `${base}-dev.g${shortCommit(commit)}`;

export function createDevelopBuilder(d: { root: string; pkgRoot: string; exec: BuildExec }): DevelopBuilder {
  const source = join(d.root, "source");
  const builds = join(d.root, "builds");
  const tarball = (version: string) => join(builds, `squadrant-${version}.tgz`);
  const pack = (dir: string) => d.exec(["npm", "pack", dir, "--silent", "--ignore-scripts", "--pack-destination", builds], { cwd: d.root });

  return {
    tarball,
    newest() {
      const sha = d.exec(["git", "ls-remote", REPO, "refs/heads/develop"]).split(/\s/)[0];
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`no develop branch at ${REPO}`);
      return sha;
    },
    build(commit) {
      rmSync(builds, { recursive: true, force: true });
      for (const dir of [source, builds]) mkdirSync(dir, { recursive: true });
      const run = (...argv: string[]) => d.exec(argv, { cwd: source, env: { CI: "true" } });
      run("git", "init", "-q");
      run("git", "fetch", "-q", "--depth", "1", REPO, commit);
      run("git", "checkout", "-q", "--force", "--detach", "FETCH_HEAD");
      run("git", "clean", "-qffdx", "-e", "node_modules");
      run("pnpm", "install", "--frozen-lockfile");
      run("pnpm", "build");

      // The CLI syncs its templates and skills on every start. An isolated config keeps that off the live install.
      const env = { SQUADRANT_CONFIG: join(d.root, "try", "config.json") };
      for (const file of ["index.js", "squadrantd.js"]) d.exec([process.execPath, join(source, "dist", file), "--help"], { cwd: source, env });

      const manifest = join(source, "package.json");
      const pkg = JSON.parse(readFileSync(manifest, "utf-8")) as { version: string };
      const version = developVersion(pkg.version, commit);
      writeFileSync(manifest, JSON.stringify({ ...pkg, version }, null, 2) + "\n");
      pack(source);
      return version;
    },
    packInstalled(version) {
      pack(d.pkgRoot);
      return tarball(version);
    },
  };
}
