import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

let _cached: string | undefined;

function resolveBin(): string {
  // 1. Env var override
  const envBin = process.env.SQUADRANT_CMUX_BIN;
  if (envBin && existsSync(envBin)) return envBin;

  // 2. Optional cmuxBin field in config.json
  try {
    const configPath = join(homedir(), ".config", "squadrant", "config.json");
    if (existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      const cfgBin: unknown = cfg.cmuxBin;
      if (typeof cfgBin === "string" && existsSync(cfgBin)) return cfgBin;
    }
  } catch { /* harmless: loadConfig tells of a damaged config; the other places are tried */ }

  // 3. PATH lookup
  try {
    const which = execFileSync("which", ["cmux"], { encoding: "utf-8" }).trim();
    if (which && existsSync(which)) return which;
  } catch { /* harmless: cmux is not on PATH, and the known places are tried */ }

  // 4. Fallback (backward compat for macOS .app install)
  return "/Applications/cmux.app/Contents/Resources/bin/cmux";
}

export function resolveCmuxBin(): string {
  return _cached ??= resolveBin();
}

export function resetCmuxBinCache(): void {
  _cached = undefined;
}
