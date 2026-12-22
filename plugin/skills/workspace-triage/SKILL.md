---
name: workspace-triage
description: "Weekly clean-up of the workspace catalog: classify the inbox, propose kinds, find replaced documents, and give the operator one list to decide. Use when asked to triage the workspace or when `squadrant workspace status` shows a large inbox."
---

# Workspace triage

You prepare; the operator decides. This pass sorts what is clear and ends in one list. It deletes nothing, moves nothing, and does not edit `kinds.yaml`.

Run `squadrant workspace status` first. If it says "no catalog yet", stop and tell the operator: `reconcile` would create the catalog, and the first scan is theirs to start.

## Steps

1. **Bring the catalog up to date and read it.**

   ```bash
   squadrant workspace reconcile
   squadrant workspace status --json      # inbox size, kinds, proposed kinds, delete list
   squadrant workspace find / --kind unsorted --json   # the inbox: every path contains a slash
   ```

2. **Sort the inbox.** Open an item only as far as needed to tell what it is.
   - An existing kind fits: `squadrant workspace add <path> --kind <kind>`.
   - None fits: `squadrant workspace add <path> --propose-kind <name> --meta why="<one line>"`. Use one name for one sort of document; do not invent near-duplicates.
   - Not sure: leave it and put it on the list. A kind that is deleted after a while (`brief`, `evidence`, `scratch`) needs certainty, because a wrong choice puts the document on the delete list.
   - Many items from one folder: suggest one rule for `kinds.yaml` instead of sorting them one by one.

3. **Look for replaced documents.** Among current items of the same kind and project, find pairs whose titles describe the same thing. List them with both ids and dates. Do not run `supersede` before the operator confirms.

4. **Read the delete list:** `squadrant workspace sweep`, never with `--apply`. Point out anything on it that looks worth keeping, such as a written report among screenshots.

5. **Give the operator one list**, in the language they use with you:
   - kinds to accept: name, how many items, why, and the lines to add to `kinds.yaml`;
   - pairs to confirm: new title and id, old title and id;
   - ready to delete: count and size, plus your doubts;
   - left in the inbox: count, and what you need to know.

After the operator answers, run the confirmed `supersede` commands. The operator edits `kinds.yaml` and runs `sweep --apply`.
