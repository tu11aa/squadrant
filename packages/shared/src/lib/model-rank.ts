/** Claude's models from the weakest to the strongest, by the word in an alias or a full id. */
const RANK = ["haiku", "sonnet", "opus", "fable"] as const;

/** Its place in that order; -1 for a name that is none of them. */
export const modelRank = (model: string | undefined): number => RANK.findIndex((r) => model?.includes(r));

/** A captain is never weaker than Opus (t73). A name nobody here knows counts as strong enough. */
export const tooWeakForCaptain = (model: string): boolean => { const r = modelRank(model); return r >= 0 && r < RANK.indexOf("opus"); };

/** How people call it: "Sonnet"; the name itself when it is none of them. */
export const modelWord = (model: string): string => { const w: string | undefined = RANK[modelRank(model)]; return w ? w[0].toUpperCase() + w.slice(1) : model; };
