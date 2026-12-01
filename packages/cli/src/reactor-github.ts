import { createGithubSource, realGh } from "./lib/reactor/sources/github.js";

async function main(): Promise<void> {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const input = JSON.parse(raw) as { topics: string[]; live: string[]; state: unknown };
  const result = await createGithubSource(realGh, (m) => process.stderr.write(m + "\n")).poll(input);
  process.stdout.write(JSON.stringify(result));
}

// Set exitCode and let the process end naturally so piped stdout drains fully.
main().then(
  () => {
    process.exitCode = 0;
  },
  (err) => {
    process.stderr.write(String(err instanceof Error ? err.message : err) + "\n");
    process.exitCode = 1;
  },
);
