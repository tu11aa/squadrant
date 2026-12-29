// The page's script. It reads `data` every few seconds and redraws only the part that changed, so typed text, the
// focus and an open fault stay where they are.
export const CLIENT = String.raw`
var ICONS={live:'<path d="M3 12h4l3-7 4 14 3-7h4"/>',sys:'<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M9 20h6M12 16v4"/>',funnel:'<path d="M4 6h16M7 12h10M10 18h4"/>',play:'<path d="M7 5l12 7-12 7z"/>',hand:'<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16v.5"/>',check:'<path d="M5 12l5 5 9-10"/>',x:'<path d="M6 6l12 12M18 6L6 18"/>',clock:'<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',folder:'<path d="M3 7h6l2 2h10v10H3z"/>',hard:'<path d="M5 20v-5M12 20V10M19 20V4"/>',eye:'<path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/>'};
function ic(n,s){return '<svg width="'+(s||16)+'" height="'+(s||16)+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+ICONS[n]+'</svg>';}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function $(id){return document.getElementById(id);}
function two(n){return (n<10?'0':'')+n;}
function day(d){return d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate());}
function plus(s,n){var d=new Date(s+'T12:00:00');d.setDate(d.getDate()+n);return day(d);}
function hhmm(t){var d=new Date(t);return two(d.getHours())+':'+two(d.getMinutes());}
function when(t){var d=new Date(t),k=day(d),n=day(new Date());return (k===n?'today':k===plus(n,-1)?'yesterday':d.getDate()+' '+d.toLocaleString('en',{month:'short'}))+' '+hhmm(t);}
var NOW=day(new Date());
var S={view:'faults',when:'day',find:'',from:plus(NOW,-6),to:NOW,open:null,detail:null,sure:null,running:0,data:null};
var drawn={};
function put(id,html){if(drawn[id]===html)return false;drawn[id]=html;$(id).innerHTML=html;return true;}
function seg(items,cur,attr){return '<span class="seg">'+items.map(function(x){return '<button type="button" class="'+(x[0]===cur?'on':'')+'" '+attr+'="'+x[0]+'">'+(x[2]?ic(x[2],14):'')+x[1]+'</button>';}).join('')+'</span>';}
function sec(icn,t,right,body){return '<section class="sec"><h2>'+ic(icn,17)+t+'<span class="r lbl">'+(right||'')+'</span></h2>'+body+'</section>';}
var NAMES={daemon:'Daemon',messages:'Messages',crews:'Crews',planner:'Planner','done-steps':'Done steps',hooks:'Hooks',commands:'Commands',patrol:'Patrol',captains:'Captains',gate:'Gate','plugin-control':'Plugin control',agents:'Agents',cmux:'cmux',github:'GitHub',telegram:'Telegram',router:'Router',knowledge:'Knowledge',documents:'Documents',dashboard:'Dashboard',config:'Config',update:'Update'};
var STATE={fault:['hand','w','a fault','warn'],seen:['clock','o','seen','soft'],look:['eye','l','worth a look','soft'],repaired:['check','gr','repaired by script','good'],ignored:['x','o','ignored','soft']};
function tags(f){var s=STATE[f.state];return '<span class="b">'+esc(NAMES[f.area]||f.area)+'</span><span class="b">'+f.count+(f.state==='look'&&f.look!=='line'?' cards':f.state==='look'?(f.count===1?' day':' days'):f.count===1?' time':' times')+'</span><span class="b '+s[3]+'">'+s[2]+'</span>'+(f.task?'<span class="b">card '+esc(f.task)+'</span>':'')+f.projects.map(function(p){return '<span class="b soft">'+esc(p)+'</span>';}).join('');}
function row(f){var s=STATE[f.state];return '<button type="button" class="fr '+s[1]+'" data-open="'+f.id+'"><span class="fic">'+ic(s[0],19)+'</span><span><span class="t">'+esc(f.title.split('\n')[0])+'</span><span class="m">'+tags(f)+'</span></span><span class="when">'+esc(when(f.lastAt))+'</span></button>';}
function topHtml(st){
 var says=!st.on?'Off. Nobody looks for faults.':(st.open?st.open+(st.open===1?' fault is':' faults are')+' open.':'No open fault.')+(st.offline?' No network: hanging work waits.':'')+(st.seen?' '+st.seen+' seen, not often enough to count.':'')+(st.look?' '+st.look+' worth a look.':'');
 return '<div><h1>Patrol</h1><p>'+esc(says)+'</p></div>'+seg([['faults','Faults','live'],['settings','Settings','sys']],S.view,'data-view')+'<span class="sp"></span>'+
 (st.on?'<span class="lbl runl">'+(S.running?'Looking at everything…':st.lastRun?'Last look '+hhmm(st.lastRun.at):'No run yet')+'</span><button type="button" class="btn pri" data-run'+(S.running?' disabled':'')+'>'+ic('play',14)+'Run now</button>':'')+
 '<span class="pt-on">'+(st.on?'On':'Off')+'<button type="button" class="sw'+(st.on?' on':'')+'" role="switch" aria-checked="'+st.on+'" aria-label="Patrol" data-sw></button></span>';}
function partsHtml(st){return st.areas.map(function(a){return '<span class="part '+(a.open?'w':'g')+'"><i></i>'+esc(NAMES[a.area]||a.area)+(a.open?' <small>'+a.open+' open</small>':'')+'</span>';}).join('');}
function says(){return S.find?'Searches all days, newest 50.':S.when==='range'?'At most 30 days.':'What is open always shows, whatever its day.';}
function barHtml(){return '<label class="find">'+ic('funnel',15)+'<input id="find" type="search" placeholder="Search all faults: words, module, card" aria-label="Search faults" value="'+esc(S.find)+'"></label>'+seg([['day','Today'],['week','7 days'],['range','Range']],S.when,'data-when')+(S.when==='range'?'<span class="rng"><input type="date" id="from" aria-label="From" value="'+S.from+'" max="'+NOW+'"> to <input type="date" id="to" aria-label="To" value="'+S.to+'" max="'+NOW+'"></span>':'')+'<span class="lbl" id="says"></span>';}
function listHtml(){var all=S.data.faults,open=all.filter(function(f){return f.state==='fault'||f.state==='seen';}),look=all.filter(function(f){return f.state==='look';}),fixed=all.filter(function(f){return f.state==='repaired';}),ig=all.filter(function(f){return f.state==='ignored';});
 if(S.find&&!all.length)return '<div class="offb">Nothing found for "'+esc(S.find)+'".</div>';
 return sec('live','Faults','',open.map(row).join('')||'<p class="hint">Nothing is open.</p>')+
  (look.length?sec('eye','Worth a look','no fault: the same refusal on 3 cards or more in 7 days, or the same line in the log 500 times or more in a day',look.map(row).join('')):'')+
  sec('check','Repaired by script','',fixed.map(row).join('')||'<p class="hint">Nothing in this time.</p>')+
  (ig.length?sec('x','Ignored','they come back when they get worse',ig.map(row).join('')):'');}
function settingsHtml(st){return sec('hard','Limits','','<div class="kv"><label for="every">Look for hanging work every</label><span><input class="in" id="every" type="number" min="5" max="240" value="'+st.everyMinutes+'"> min</span><span class="h">Everything else is seen within a minute.</span></div><p class="hint">The switch and this limit are yours. An agent changes them only with your words.</p>');}
function askHtml(){return S.sure?'<div class="q"><div class="who">'+ic('hand',13)+'Switch Patrol off?</div><p>'+esc(S.sure)+'</p><div><button type="button" class="btn sm pri" data-off>Switch off, and to Manual</button> <button type="button" class="btn sm ghost" data-keep>Keep it on</button></div></div>':'';}
function draw(){
 if(!S.data)return;var st=S.data.status,faults=S.view==='faults';
 put('top',topHtml(st));put('ask',askHtml());
 $('parts').hidden=!(faults&&st.on);put('parts',partsHtml(st));
 $('bar').hidden=!faults;
 var key=S.when+'|'+(S.when==='range');if(drawn.barKey!==key){drawn.barKey=key;drawn.bar=undefined;put('bar',barHtml());}
 $('says').textContent=says();
 if(!faults){if(drawn.view!=='settings'){drawn.view='settings';drawn.list=undefined;}if(!$('list').contains(document.activeElement))put('list',settingsHtml(st));return;}
 drawn.view='faults';
 put('list',(st.on?'':'<div class="offb">Patrol is off. Faults are not collected or repaired. What was collected stays.</div>')+listHtml());
}
function whatHappens(f){return f.title===f.title.split('\n')[0]?'':'<dt>What happens</dt><dd>'+esc(f.title)+'</dd>';}
function drawerHtml(){var d=S.detail;if(!S.open||!d||d.fault.id!==S.open)return '';var f=d.fault;
 return '<div class="scrim" data-close><aside class="drawer" tabindex="-1" role="dialog" aria-label="Fault"><button type="button" class="x" data-close aria-label="Close">'+ic('x',18)+'</button><div class="dh"><span class="b">'+f.id+'</span>'+tags(f)+'</div><h2>'+esc(f.title.split('\n')[0])+'</h2>'+
 '<dl>'+whatHappens(f)+'<dt>Kind</dt><dd>'+esc(f.kind)+(f.place?' in '+esc(f.place):'')+'</dd><dt>First</dt><dd>'+esc(when(f.firstAt))+'</dd><dt>Last</dt><dd>'+esc(when(f.lastAt))+'</dd>'+(f.ignored?'<dt>Ignored</dt><dd>'+esc(f.ignored.why)+'</dd>':'')+'</dl>'+
 '<div class="sub2">Evidence <small class="lbl">stays on this Mac</small></div>'+(d.evidence.map(function(e){var t=[when(e.at)+(e.version?'  v'+e.version:'')+(e.project?'  '+e.project:''),e.what].concat(e.error&&e.error.stack?[e.error.stack]:[],e.lines||[]);return '<div class="ev">'+esc(t.join('\n'))+'</div>';}).join('')||'<p class="hint">None.</p>')+
 '<div class="sub2">What happened</div><ul class="steps">'+f.history.map(function(h){return '<li><i></i><span>'+esc(when(h.at)+' '+h.text)+'</span></li>';}).join('')+'</ul>'+
 '<div class="acts"><button type="button" class="btn sm" data-evidence="'+f.id+'">'+ic('folder',13)+'Evidence</button>'+(f.state==='ignored'?'':'<input id="why" placeholder="Why ignore it?" aria-label="Why ignore it"><button type="button" class="btn sm ghost" data-ignore="'+f.id+'">Ignore</button>')+'</div></aside></div>';}
function drawer(){var fresh=!drawn.layer;if(put('layer',drawerHtml())&&fresh&&S.open){var a=document.querySelector('.drawer');if(a)a.focus();}}
var tt;function say(t){var e=$('toast');e.textContent=t;e.hidden=false;clearTimeout(tt);tt=setTimeout(function(){e.hidden=true;},3500);}
var seq=0;
function load(){var mine=++seq,q=S.find?'search='+encodeURIComponent(S.find):S.when==='day'?'':S.when==='week'?'from='+plus(NOW,-6)+'&to='+NOW:'from='+S.from+'&to='+S.to;
 NOW=day(new Date());
 return fetch('data?'+q).then(function(r){return r.json();}).then(function(d){if(mine!==seq)return;S.data=d;if(S.running&&d.status.lastRun&&d.status.lastRun.at>S.running){S.running=0;say(d.status.lastRun.did.length?'Looked at everything: '+d.status.lastRun.did.join(', '):'Looked at everything: '+(d.status.lastRun.found?d.status.lastRun.found+' found':'nothing new'));}draw();}).catch(function(){});}
function detail(){if(!S.open)return;var id=S.open;fetch('fault/'+id).then(function(r){return r.json();}).then(function(d){if(S.open!==id)return;S.detail=d;if(!document.activeElement||document.activeElement.id!=='why')drawer();}).catch(function(){});}
function act(action,input){return fetch('act',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:action,input:input||{}})}).then(function(r){return r.json();}).then(function(r){return r;},function(){return {ok:false,message:'The dashboard did not answer.'};});}
function done(r){say(r.message);load();detail();}
document.addEventListener('click',function(e){var t=e.target.closest?e.target:e.target.parentNode,q=function(a){var x=t.closest('['+a+']');return x&&(x.getAttribute(a)||'1');},v;
 if(v=q('data-open')){S.open=v;S.detail=null;return detail();}
 if(v=q('data-evidence'))return act('evidence',{fault:v}).then(done);
 if(v=q('data-ignore'))return act('ignore',{fault:v,why:$('why').value}).then(done);
 if(t.closest('.drawer')&&!t.closest('.x'))return;
 if(q('data-close')){S.open=null;return drawer();}
 if(v=q('data-when')){S.when=v;draw();return load();}
 if(v=q('data-view')){S.view=v;drawn.list=undefined;return draw();}
 if(q('data-run')){S.running=(S.data.status.lastRun||{}).at||1;draw();return act('run').then(function(r){if(!r.ok){S.running=0;say(r.message);draw();}});}
 if(q('data-sw')){var on=!S.data.status.on;return act('switch',{on:on}).then(function(r){if(!r.ok&&r.open){S.sure=r.message;return draw();}done(r);});}
 if(q('data-off')){S.sure=null;draw();return act('switch',{on:false,confirm:true}).then(done);}
 if(q('data-keep')){S.sure=null;return draw();}
});
var typing;
document.addEventListener('input',function(e){if(e.target.id==='find'){S.find=e.target.value;$('says').textContent=says();clearTimeout(typing);typing=setTimeout(load,200);}});
/* the other end follows, so the range is never longer than 30 days or upside down */
document.addEventListener('change',function(e){var id=e.target.id,v=e.target.value;
 if(id==='every')return act('every',{minutes:Number(v)}).then(done);
 if((id!=='from'&&id!=='to')||!v)return;if(v>NOW)v=NOW;S[id]=v;
 if(id==='from'){if(S.to<v)S.to=v;if(S.to>plus(v,29))S.to=plus(v,29);}else{if(S.from>v)S.from=v;if(S.from<plus(v,-29))S.from=plus(v,-29);}
 $('from').value=S.from;$('to').value=S.to;load();});
document.addEventListener('keydown',function(e){if(e.key==='Escape'){S.open=null;drawer();}});
/* The dashboard asks before it reloads the whole page. */
globalThis.sqHeld=function(){var a=document.activeElement;return !!(S.open||S.sure||S.find||S.running||S.view!=='faults'||S.when!=='day'||(a&&a.tagName==='INPUT'));};
load();setInterval(function(){if(!document.hidden){load();}},3000);
`;
