# Numbers

Each take writes `metrics.json` in the run folder and appends the same object, on one line, to `<project>/tools/live-check/runs.jsonl`. A value nobody can supply is `null`, never 0.

| Field | Meaning | From |
|---|---|---|
| `run`, `take`, `tool_version`, `sha`, `pr`, `task`, `started_at`, `ended_at` | what ran | process |
| `phase_secs` | `{doctor, setup, checks, report, cleanup}` | process |
| `slowest` | the 3 slowest checks, `[{id, secs}]` | process |
| `results` | `{pass, fail, fixed, unsure, deferred, by_hand, measured, judged}` | process |
| `findings_reported` | findings in the report | process |
| `defects_confirmed` | of those, real | `note` |
| `false_fails` | FAILs that were the check's fault | `note` |
| `escaped` | defects a person found later | `note`, later |
| `planted`, `planted_caught` | faults put in on purpose, and caught | process |
| `tool_failures`, `reruns` | steps broken for a tool reason; repeats | process |
| `kit_fixes`, `handed_to_person` | changes to the tool; steps given to the person | process or `note` |
| `printed_chars` | characters the tool printed to the session | process |
| `files_opened_chars`, `shots_opened` | what the session opened | `note` |
| `shots_taken` | pictures taken | process |
| `judge_tokens` | tokens of the judging sessions | process |
| `tokens` | tokens of the whole task, when the harness reports it | harness, else `null` |
| `run_dir_bytes` | size of the run folder | process |

## `stats`

One short table over the last N runs: slowest phase, steps that fail most for tool reasons, printed characters per check, confirmed against reported, false-fail rate. It prints **no signal** when N runs passed everything, confirmed no defect and caught no planted fault: then look at whether the checks check anything.
