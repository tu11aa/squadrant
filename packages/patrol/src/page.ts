// The Patrol tab's page: one document, no network but its own. Taken from the approved prototype.
import { PANEL_CSS } from "@squadrant/shared";
import { DANGERS } from "./danger.js";
import { CLIENT } from "./page-client.js";
import { STYLE } from "./page-style.js";

export function renderPatrolPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Patrol</title>
<style>${PANEL_CSS}${STYLE}</style></head><body>
<div class="pl">
<div class="pl-top" id="top"></div>
<div class="scroll"><div class="pt-wrap">
<div id="ask"></div>
<div id="parts" class="parts"></div>
<div id="bar" class="fbar" hidden></div>
<div id="list" class="pt-list"></div>
</div></div>
</div>
<div id="layer"></div><div class="toast" id="toast" role="status" hidden></div>
<script>(function(){
var DANGERS=${JSON.stringify(DANGERS)};
${CLIENT}
})();</script>
</body></html>
`;
}
