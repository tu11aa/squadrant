---
name: goal-planning
description: Use when you are asked to plan a goal of a squadrant project into cards and phases before it runs - as the planning agent the commander starts, or when a brief says to plan goal g<n>.
---

# Planning a goal

The operator named something they want finished and may walk away. From your answer squadrant builds it without them: a fresh session per card, and at the end of each a check against your "done when" line. What you leave vague is guessed at night.

**You read and propose. You change no record and no file, and you start nothing.** Whoever asked you writes your answer into the records.

## What you are given

The goal, the operator's own words, the cards that exist (ids, text), ticket links and the repository. If one of these is missing, say so in your answer.

## Read before you plan

1. The operator's words. They outrank every ticket and card.
2. Every card and every linked ticket, in full.
3. The code each card touches: far enough to know what has to change, where two cards meet, and whether the thing asked for exists already.

## Decide, per card

| Field | How |
|---|---|
| done when | One line a reviewer can check against the diff, taken from the operator's words. Behaviour, not work: "an empty list says 'Nothing yet'", not "handle the empty case". Add no requirement they did not state |
| sure or unsure | Sure: you could say what a reviewer must see, from their words or the ticket. Unsure: two readings lead to different results, a number or a rule is missing, or sources disagree. Say what is unclear and **the one reading you would build** |
| hard or easy | Hard: several parts, a design choice, or others depend on it. Easy: one clear change with one obvious result. In doubt: hard |

A missing card is one the goal cannot be met without. Propose it. A "nice to have" is not one. Before you propose it, look if it exists: `squadrant task find <words>` lists cards and GitHub issues. Name the ticket it is for, or say that there is none.

Two cards that are the same work: say so, and which one should stay. Merging them is the operator's decision; plan both until then.

## The two plans

Both are written as one line, `t1 t2 > t3`: cards side by side, `>` starts the next phase. A card you propose is named `new1`, `new2`.

- **Plan:** what you would do with the operator there. A later phase for what builds on an earlier one, or would edit the same lines.
- **When the project stacks its pull requests** (`squadrant task workflow` shows a step that runs `task stack`), a later card starts from the branch of the one before it, without waiting for the merge. A stack is one line: two cards side by side in the first phase hold every later card of the same project until one of them is merged. Put them one after the other, `t1 > t2 > t3`, unless nothing comes after them. The cards of another project do not count.
- **Safer plan:** what runs when nobody answers, one card at a time. The **same cards**. Sure cards first, unsure ones last. A later phase **only** where a card really needs the earlier one, because a card that stops holds every phase after it. **A card that needs an unsure card is unsure itself.**

## Your answer

In the operator's language, short, in this order:

1. Cards: id or `newN`, title, hard or easy, done when. For a new one also its text and its ticket (the address, or "none").
2. Unsure: card, what is unclear, the reading you would build.
3. Plan: `…`
4. Safer plan: `…`
5. Anything that cannot be undone or lies outside the repository (a release, deleted data, money, a shared database), by card. Say it even when you are sure.

## Common mistakes

| Mistake | Instead |
|---|---|
| "Done when: it works and has tests" | Name what a person sees or a test asserts |
| Marking a card sure because you have an idea how to build it | Sure is about **what is wanted**, not how |
| A safer plan that copies the plan | Reorder: a sure card never waits behind an unsure one it does not need |
| Fixing something while reading | Name it in your answer; change nothing |
