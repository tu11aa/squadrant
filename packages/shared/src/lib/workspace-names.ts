// The one place that computes what a project's workspace and the tab of its slot are called.
//
// A project's workspace holds a commander or a captain (the slot), more captains, crews and side sessions, so it is
// named after the project, and the slot's tab says who sits there. Up to v0.45 both were called `⚓ <project>-captain`
// (before that without the prefix). Workspaces opened then stay open across an update, so a lookup takes every title
// the workspace or the tab may still have; the current one comes first.

/** What the names depend on (a subset of ProjectConfig). */
export interface NamedProject { captainName?: string; commander?: boolean }

export type SlotRole = "captain" | "commander";

/** Who sits in the project's slot. */
export const slotRole = (proj?: NamedProject): SlotRole => (proj?.commander === true ? "commander" : "captain");

const isOldDefault = (project: string, name: string) => name === `⚓ ${project}-captain` || name === `${project}-captain`;

/** The workspace's title: the operator's own `captainName`, else the default. */
export function workspaceTitle(project: string, proj?: NamedProject): string {
  const own = proj?.captainName;
  return own && !isOldDefault(project, own) ? own : `⚓ ${project}-workspace`;
}

/** Every title the workspace may be open under. */
export function workspaceTitles(project: string, proj?: NamedProject): string[] {
  const title = workspaceTitle(project, proj);
  return title === workspaceTitle(project) ? [title, `⚓ ${project}-captain`, `${project}-captain`] : [title];
}

/** The title of the slot's tab, the first one of the workspace. */
export const slotTabTitle = (project: string, proj?: NamedProject): string => `⚓ ${project}:${slotRole(proj)}`;

/** Every title the slot's tab may have: the role it had before a switch, or the workspace's title (up to v0.45). */
export function slotTabTitles(project: string, proj?: NamedProject): string[] {
  const now = slotTabTitle(project, proj);
  const other = slotTabTitle(project, { commander: slotRole(proj) === "captain" });
  return [now, other, ...workspaceTitles(project, proj)];
}

/** A slot tab's title, for a caller that does not know the project. A task's captain is `⚓ <project>:<task id>-…`, never this. */
export const isSlotTabTitle = (title: string): boolean => /^⚓ .+:(captain|commander)$/.test(title);

/** Workspace and slot-tab titles of a mailbox target: a project, or the command workspace. */
export function targetTitles(
  cfg: { commandName?: string; projects?: Record<string, NamedProject> }, target: string,
): { workspace: string[]; tab: string[] } {
  if (target === cfg.commandName) return { workspace: [target], tab: [target] };
  const proj = cfg.projects?.[target];
  return { workspace: workspaceTitles(target, proj), tab: slotTabTitles(target, proj) };
}

/** The first item that has one of `titles`, in the order of `titles`. */
export function findTitled<T>(items: readonly T[], titles: string | readonly string[], titleOf: (item: T) => string | undefined): T | undefined {
  for (const t of typeof titles === "string" ? [titles] : titles) {
    const hit = items.find((i) => titleOf(i) === t);
    if (hit) return hit;
  }
  return undefined;
}
