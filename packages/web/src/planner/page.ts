// #1269: the Planner page: one HTML document with its styles, its script and the first read of the board.
import { DRAWER_RESIZE_CSS, DRAWER_RESIZE_SCRIPT, PANEL_CSS, PLANNER_MOVES, PLANNER_STAYS } from "@squadrant/shared";
import { CARD_SCRIPT } from "./client-cards.js";
import { CLIENT_SCRIPT } from "./client.js";
import { AUTO_STYLE } from "./style-auto.js";
import { PLANNER_STYLE } from "./style.js";
import { VIEW_SCRIPT } from "./view.js";

/** Safe inside a <script> element: with every "<" escaped, no "</script>" can appear. */
const embed = (json: string) => json.replace(/</g, "\\u003c");

/** `first`: the JSON of the first read ({mark, data}) or {error}. */
export function renderPlannerPage(first: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Planner</title>
<style>${PANEL_CSS}${PLANNER_STYLE}${AUTO_STYLE}${DRAWER_RESIZE_CSS}</style></head><body>
<div class="pl" id="pl"></div><div id="layer"></div><div class="toast" id="toast" role="status" hidden></div>
<script type="application/json" id="data">${embed(first)}</script>
<script>(function(){
var MOVES=${JSON.stringify(PLANNER_MOVES)},STAYS=${JSON.stringify(PLANNER_STAYS)};
${DRAWER_RESIZE_SCRIPT}
${VIEW_SCRIPT}
${CARD_SCRIPT}
${CLIENT_SCRIPT}
})();</script>
</body></html>
`;
}
