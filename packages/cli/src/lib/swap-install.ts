// The installed squadrant as a folder that is swapped with two renames, a tenth of a millisecond apart. `npm i -g` over the live folder leaves half a second
// without files, in which every hook of a live session fails; and the build before stays here as a whole folder, so
// that taking it back needs neither npm nor a network. Only for npm: pnpm and yarn have the version in the path.
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectInstallManager, reportFault, stateRoot, toolMarksDir } from "@squadrant/shared";
import { changeUpdateState, isRecent, readUpdateState, takesBack, type TakenBack } from "@squadrant/patrol";

/** npm leaves names with a dot alone in a global folder. */
const NEXT = ".squadrant-next", PREVIOUS = ".squadrant-previous", BAD = ".squadrant-bad";

const beside = (pkgRoot: string, name: string) => join(dirname(pkgRoot), name);
export const previousFolder = (pkgRoot: string): string => beside(pkgRoot, PREVIOUS);
export const stageFolder = (pkgRoot: string): string => beside(pkgRoot, NEXT);
/** Where npm puts the package below the prefix `stageFolder`. */
export const stagedPackage = (pkgRoot: string): string => join(stageFolder(pkgRoot), "lib", "node_modules", "squadrant");

/** Can this one be swapped: a copy that npm installed for the whole machine? */
export const isNpmInstall = (pkgRoot: string): boolean =>
  /[\\/]lib[\\/]node_modules[\\/]squadrant$/.test(pkgRoot) && detectInstallManager(pkgRoot) === "npm";

interface Manifest { version?: string; bin?: unknown; dependencies?: unknown }
const manifest = (pkgRoot: string) => JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf-8")) as Manifest;
export function versionIn(pkgRoot: string): string | undefined {
  try { return manifest(pkgRoot).version; } catch { /* harmless: no such build, or one too broken to say its version */ return undefined; }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Does the daemon have to be restarted for `next`? Not when its file and the packages it loads are the same. */
export const changesDaemon = (pkgRoot: string, next: string): boolean => {
  const file = (dir: string) => readFileSync(join(dir, "dist", "squadrantd.js"));
  return !file(pkgRoot).equals(file(next)) || !same(manifest(pkgRoot).dependencies, manifest(next).dependencies);
};

/** The same for going back, where the installed build may be too broken to be read: then the daemon is restarted. */
export const backChangesDaemon = (pkgRoot: string): boolean => { try { return changesDaemon(pkgRoot, previousFolder(pkgRoot)); } catch { /* harmless: a build that cannot be read is restarted */ return true; } };

/** Puts `next` in the place of the live folder, which goes to `aside`. A step that fails leaves the live one where it was. */
function swap(live: string, next: string, aside: string): void {
  rmSync(aside, { recursive: true, force: true });
  renameSync(live, aside);
  try { renameSync(next, live); } catch (e) { renameSync(aside, live); throw e; }
}

/** The staged build goes live, and the live one is kept as the build before. */
export function swapIn(pkgRoot: string): void {
  const next = stagedPackage(pkgRoot);
  // The commands on the PATH are links that npm made; a swap does not make new ones.
  if (!same(manifest(pkgRoot).bin, manifest(next).bin)) throw new Error("its commands are other ones than those that are installed, so it has to be installed by npm once");
  swap(pkgRoot, next, previousFolder(pkgRoot));
}

export function swapBack(pkgRoot: string): void {
  const bad = beside(pkgRoot, BAD);
  swap(pkgRoot, previousFolder(pkgRoot), bad);
  rmSync(bad, { recursive: true, force: true });
}

export interface TakeBackDeps {
  pkgRoot: string;
  now(): number;
  restart(why: string): void;
  /** Waits for an answer of the daemon. */
  answers(): Promise<boolean>;
  stateRoot?: string;
}

/**
 * Take the last update back, and update nothing any more until the operator says so. `always`: restart the daemon also
 * when both builds have the same one. `recent`: only an update that can be the reason for what goes wrong now.
 */
export async function takeBack(why: string, o: { always?: boolean; recent?: boolean }, d: TakeBackDeps): Promise<TakenBack | undefined> {
  const root = d.stateRoot ?? stateRoot(), was = readUpdateState(root), before = previousFolder(d.pkgRoot);
  const last = takesBack(was, versionIn(d.pkgRoot), versionIn(before));
  if (!last || (o.recent && !isRecent(last, d.now())) || !existsSync(join(before, "dist", "squadrantd.js"))) return undefined;
  const { to: bad, from: back } = last;
  const restart = !!o.always || backChangesDaemon(d.pkgRoot);
  // Written first: whatever happens from here on, this build is not installed again by itself.
  const stop = (s: typeof was) => { s.stopped = { at: d.now(), bad, back, why }; const c = /-dev\.g([0-9a-f]{8})$/.exec(bad)?.[1]; if (c) s.bad = c; delete s.waits; delete s.tried; };
  changeUpdateState(root, stop, `${bad} was taken back: ${why}. ${back} runs again.`, d.now());
  try { swapBack(d.pkgRoot); } catch (e) { changeUpdateState(root, (s) => { delete s.stopped; }, `${bad} could not be taken back: ${(e as Error).message}`, d.now()); throw e; }
  // A build from before the marks never takes one away, and the hooks of open sessions would go on looking at it.
  rmSync(toolMarksDir(root), { recursive: true, force: true });
  try { if (restart) d.restart(`update taken back: ${why}`); } catch (e) {
    reportFault({ area: "daemon", what: "the daemon could not be restarted on the build before", error: e, first: true }, { stateRoot: root });
    return { bad, back, answers: false };
  }
  return { bad, back, answers: await d.answers() };
}
