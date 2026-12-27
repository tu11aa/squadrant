// t35: while automatic mode has something to do the machine must not sleep, and it should know when it runs on battery.
import { execFile, spawn, type ChildProcess } from "node:child_process";

export interface PowerState { onBattery: boolean; percent: number }
export interface Power {
  /** Can this machine be kept awake? */
  can: boolean;
  /** Keep the machine awake, or let it sleep again. Asked often. macOS only; elsewhere nothing happens. */
  keep(on: boolean): void;
  /** Undefined where it cannot be told. */
  read(): Promise<PowerState | undefined>;
}

/** What `pmset -g batt` prints. A Mac without a battery names no percentage. */
export function parsePower(text: string): PowerState | undefined {
  const from = /drawing from '([^']+)'/.exec(text)?.[1];
  if (!from) return undefined;
  return { onBattery: from === "Battery Power", percent: Number(/(\d+)%/.exec(text)?.[1] ?? 100) };
}

export function createPower(o: { platform?: string; pid?: number; start?: (cmd: string, args: string[]) => ChildProcess } = {}): Power {
  const mac = (o.platform ?? process.platform) === "darwin";
  const start = o.start ?? ((cmd, args) => spawn(cmd, args, { stdio: "ignore" }));
  let child: ChildProcess | undefined;
  return {
    can: mac,
    keep(on) {
      if (!mac || on === !!child) return;
      if (!on) { const c = child; child = undefined; c?.kill(); return; }
      // -i and -s: no sleep, the display may go dark. -w: it ends with this daemon, also when that is killed.
      const c = start("caffeinate", ["-is", "-w", String(o.pid ?? process.pid)]);
      child = c;
      const gone = () => { if (child === c) child = undefined; };
      c.on("exit", gone); c.on("error", gone);
    },
    read: () => new Promise((resolve) => {
      if (!mac) { resolve(undefined); return; }
      execFile("pmset", ["-g", "batt"], { timeout: 5000 }, (err, out) => resolve(err ? undefined : parsePower(out)));
    }),
  };
}
