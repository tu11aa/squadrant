// The left edge that resizes a drawer, for the pages that have one (Planner, Documents). Plain text to the build.
// A page: puts DRAWER_RESIZE_CSS after its own .drawer rules, sets --drawer-normal there, runs DRAWER_RESIZE_SCRIPT,
// and puts drawerEdge(normalWidth) inside each drawer it draws. The width is one per browser, for every drawer.

export const DRAWER_RESIZE_CSS = String.raw`
.drawer{--dw:clamp(360px,var(--drawer-w,var(--drawer-normal)),calc(100vw - 80px));width:var(--dw);max-width:100%;box-sizing:border-box}
.drawer-edge{position:fixed;top:0;bottom:0;right:calc(var(--dw) - 5px);width:10px;cursor:col-resize;touch-action:none;outline:0;z-index:1}
.drawer-edge::after{content:"";position:absolute;top:0;bottom:0;left:4px;width:2px;background:var(--accent);opacity:0}
.drawer-edge:hover::after,.drawer-edge:focus-visible::after,:root.drawer-drag .drawer-edge::after{opacity:.6}
:root.drawer-drag,:root.drawer-drag *{cursor:col-resize!important;-webkit-user-select:none!important;user-select:none!important}
@media (max-width:480px){.drawer{width:100%}.drawer-edge{display:none}}
`;

export const DRAWER_RESIZE_SCRIPT = String.raw`
var DRAWER_MIN=360,DRAWER_STRIP=80,DRAWER_KEY='sq-drawer-width',drawerW=0,drawerDrag=null;
function drawerMax(){return document.documentElement.clientWidth-DRAWER_STRIP;}
function drawerClamp(w,win){return Math.round(Math.max(DRAWER_MIN,Math.min(w,win-DRAWER_STRIP)));}
/** w: the operator's width, 0 for the normal one. */
function drawerApply(w){var s=document.documentElement.style;drawerW=w;if(w)s.setProperty('--drawer-w',w+'px');else s.removeProperty('--drawer-w');}
function drawerKeep(){try{if(drawerW)localStorage.setItem(DRAWER_KEY,drawerW);else localStorage.removeItem(DRAWER_KEY);}catch(e){}}
function drawerSet(w,edge){drawerApply(drawerClamp(w,document.documentElement.clientWidth));edge.setAttribute('aria-valuenow',drawerW);}
function drawerEdge(normal){return '<div class="drawer-edge" data-k="drawer-edge" id="drawer-edge" role="separator" aria-orientation="vertical" aria-label="Drawer width" tabindex="0" aria-valuemin="'+DRAWER_MIN+'" aria-valuemax="'+drawerMax()+'" aria-valuenow="'+drawerClamp(drawerW||normal,document.documentElement.clientWidth)+'"></div>';}
try{drawerApply(+localStorage.getItem(DRAWER_KEY)||0);}catch(e){}
function drawerHit(e){return e.target.closest&&e.target.closest('.drawer-edge');}
function drawerEnd(){if(!drawerDrag)return;drawerDrag=null;document.documentElement.classList.remove('drawer-drag');drawerKeep();}
document.addEventListener('pointerdown',function(e){var g=!e.button&&drawerHit(e);if(!g)return;drawerDrag=g;document.documentElement.classList.add('drawer-drag');});
// The press must not start a text selection.
document.addEventListener('mousedown',function(e){if(drawerHit(e))e.preventDefault();});
document.addEventListener('pointermove',function(e){if(!drawerDrag)return;if(!e.buttons){drawerEnd();return;}drawerSet(drawerDrag.parentNode.getBoundingClientRect().right-e.clientX,drawerDrag);});
document.addEventListener('pointerup',drawerEnd);
document.addEventListener('pointercancel',drawerEnd);
document.addEventListener('dblclick',function(e){var g=drawerHit(e);if(!g)return;drawerApply(0);drawerKeep();g.setAttribute('aria-valuenow',Math.round(g.parentNode.getBoundingClientRect().width));});
document.addEventListener('keydown',function(e){var g=drawerHit(e),d=g&&(e.key==='ArrowLeft'?40:e.key==='ArrowRight'?-40:0);if(!d)return;e.preventDefault();drawerSet((drawerW?drawerClamp(drawerW,document.documentElement.clientWidth):g.parentNode.getBoundingClientRect().width)+d,g);drawerKeep();});
`;
