// The page's script. It reads `data` every few seconds and redraws only the part that changed, so typed text, the
// focus and an open fault stay where they are.
export const CLIENT = String.raw`
var ICONS={live:'<path d="M3 12h4l3-7 4 14 3-7h4"/>',sys:'<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M9 20h6M12 16v4"/>',funnel:'<path d="M4 6h16M7 12h10M10 18h4"/>',play:'<path d="M7 5l12 7-12 7z"/>',hand:'<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16v.5"/>',check:'<path d="M5 12l5 5 9-10"/>',x:'<path d="M6 6l12 12M18 6L6 18"/>',clock:'<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',folder:'<path d="M3 7h6l2 2h10v10H3z"/>',hard:'<path d="M5 20v-5M12 20V10M19 20V4"/>',report:'<path d="M5 20V10M11 20V4M17 20v-7"/>',roll:'<path d="M20 12a8 8 0 1 1-3-6.2M20 4v5h-5"/>',q:'<path d="M5 5h14v10H10l-5 4z"/>',plan:'<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',ticket:'<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/>',eye:'<path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/>'};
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
var STATE={fault:['hand','w','a fault','warn'],seen:['clock','o','seen','soft'],look:['eye','l','worth a look','soft'],repaired:['check','gr','repaired by script','good'],ignored:['x','o','ignored','soft'],
 fixing:['roll','l','being fixed',''],waits:['hand','w','waits for you','warn'],merged:['roll','l','fix merged','good'],healed:['check','gr','healed','good'],'no-fault':['x','o','no fault','soft'],elsewhere:['x','pu','solved elsewhere','soft'],left:['x','o','left as it is','soft']};
/* What a healing is at; everything before it is through. */
var ROAD=['Cause','Ticket','Plan','Fix','Merged','On this Mac'];
function roadHtml(f){var h=f.heal,st=f.stand,at=!h||!h.task?0:st==='healed'?6:st==='merged'?5:{cause:0,ticket:1,plan:2,fix:3,merged:5,here:5}[h.step];
 var says=st==='healed'?'<b>Runs on this Mac</b>':st==='merged'?(h.here?'<b>On this Mac,</b> watched for a day':'<b>Merged,</b> not on this Mac yet'):st==='waits'?'<b>Stopped at: '+ROAD[at]+'</b>':st==='fixing'?'<b>Now: '+ROAD[at]+'</b>':'Waits for its turn';
 return '<span class="road">'+ROAD.map(function(_,i){return '<i class="'+(i<at?'d':i===at&&(st==='fixing'||st==='merged')?'n':i===at&&st==='waits'?'s':'')+'"></i>';}).join('')+'</span><span class="roadl">'+says+'</span>';}
function num(u){var m=/(\d+)$/.exec(u);return m?'#'+m[1]:'';}
function healTags(f,links){var h=f.heal,o='';if(!h)return S.data&&nextId()===f.id?'<span class="b">next in line</span>':'';
 var a=function(u,cls,t,i){return links&&/^https:\/\//.test(u)?'<a class="b k '+cls+'" target="_blank" rel="noreferrer" href="'+esc(u)+'">'+ic(i,12)+t+'</a>':'<span class="b k '+cls+'">'+t+'</span>';};
 if(h.verdict)o+=h.verdict.danger?'<span class="b crit">dangerous fix</span>':'<span class="b good">safe</span>';
 if(h.cause&&h.cause.is==='not-ours')o+='<span class="b k ours">not ours</span>';
 if(h.attempts>1)o+='<span class="b warn">second attempt</span>';
 if(h.task)o+='<span class="b">card '+esc(h.task)+'</span>';
 if(h.merged&&h.merged.pr)o+=a(h.merged.pr,'pr','PR '+num(h.merged.pr)+' merged','check');
 if(h.ticket)o+=a(h.ticket.url,'ticket',num(h.ticket.url),'ticket');
 return o+(nextId()===f.id?'<span class="b">next in line</span>':'');}
function healing(){return (S.data&&S.data.status.healing)||{};}
/* Is there a project here that heals? */
function heals(){return !!healing().project;}
function nextId(){return healing().next;}
function tags(f,links){var s=STATE[f.stand];return '<span class="b">'+esc(NAMES[f.area]||f.area)+'</span><span class="b">'+f.count+(f.stand==='look'&&f.look!=='line'&&f.look!=='no-answer'?' cards':f.stand==='look'&&f.look==='line'?(f.count===1?' day':' days'):f.count===1?' time':' times')+'</span>'+(f.stand==='fixing'||inLine(f)?'':'<span class="b '+s[3]+'">'+s[2]+'</span>')+(f.task?'<span class="b">seen on card '+esc(f.task)+'</span>':'')+f.projects.map(function(p){return '<span class="b soft">'+esc(p)+'</span>';}).join('')+healTags(f,links);}
/* A healer comes for it when it is its turn. A card that is stuck or was parked asks the operator itself. */
function inLine(f){return f.stand==='fault'&&heals()&&(!f.asked||!!(f.heal&&f.heal.asked));}
function hasRoad(f){return heals()&&(inLine(f)||(f.heal&&f.heal.task&&['fixing','merged','healed','waits'].indexOf(f.stand)>=0));}
function row(f){var s=inLine(f)?['clock','o']:STATE[f.stand];return '<button type="button" class="fr '+s[1]+'" data-open="'+f.id+'"><span class="fic">'+ic(s[0],19)+'</span><span><span class="t">'+esc(f.title.split('\n')[0])+'</span><span class="m">'+tags(f)+'</span></span><span>'+(hasRoad(f)?roadHtml(f):'')+'</span><span class="when">'+esc(when(f.lastAt))+'</span></button>';}
function topHtml(st){
 var says=!st.on?'Off. Nobody looks for faults.':(!st.open?'No open fault.':heals()?[st.waits?st.waits+(st.waits===1?' fault waits':' faults wait')+' for you':'',st.fixing?st.fixing+(st.fixing===1?' is':' are')+' being fixed':'',st.line?st.line+' in line':'',st.asked?st.asked+(st.asked===1?' stands on a card that asks':' stand on cards that ask')+' you already':''].filter(Boolean).join(', ')+'.':st.open+(st.open===1?' fault is':' faults are')+' open.')+(st.offline?' No network: hanging work waits.':'')+(st.seen?' '+st.seen+' seen, not often enough to count.':'')+(st.look?' '+st.look+' worth a look.':'');
 return '<div><h1>Patrol</h1><p>'+esc(says)+'</p></div>'+seg([['faults','Faults','live'],['settings','Settings','sys']],S.view,'data-view')+'<span class="sp"></span>'+
 (st.on?'<span class="lbl runl">'+(S.running?'Looking at everything…':st.lastRun?'Last look '+hhmm(st.lastRun.at):'No run yet')+'</span><button type="button" class="btn pri" data-run'+(S.running?' disabled':'')+'>'+ic('play',14)+'Run now</button>':'')+
 '<span class="pt-on">'+(st.on?'On':'Off')+'<button type="button" class="sw'+(st.on?' on':'')+'" role="switch" aria-checked="'+st.on+'" aria-label="Patrol" data-sw></button></span>';}
function partsHtml(st){return st.areas.map(function(a){return '<span class="part '+(a.open?'w':'g')+'"><i></i>'+esc(NAMES[a.area]||a.area)+(a.open?' <small>'+a.open+' open</small>':'')+'</span>';}).join('');}
function says(){return S.find?'Searches all days, newest 50.':S.when==='range'?'At most 30 days.':'What is open always shows, whatever its day.';}
function barHtml(){return '<label class="find">'+ic('funnel',15)+'<input id="find" type="search" placeholder="Search all faults: words, module, card, ticket" aria-label="Search faults" value="'+esc(S.find)+'"></label>'+seg([['day','Today'],['week','7 days'],['range','Range']],S.when,'data-when')+(S.when==='range'?'<span class="rng"><input type="date" id="from" aria-label="From" value="'+S.from+'" max="'+NOW+'"> to <input type="date" id="to" aria-label="To" value="'+S.to+'" max="'+NOW+'"></span>':'')+'<span class="lbl" id="says"></span>';}
/* The yellow boxes: what the operator is asked, in words, with the answers that go through the board's own door. */
var ASKS={danger:['hand','w','Dangerous fix: waits for your yes'],'no-cause':['q','r','Cause not found: nothing is fixed'],'not-ours':['x','pu','Not in squadrant: nothing is fixed'],question:['q','w','Its healer asks you'],failed:['hand','r','Two attempts did not work: nothing is merged'],back:['roll','r','The fault is back although its fix runs here'],other:['hand','w','Its card needs you']};
function askBox(f){var h=f.heal,w=h.waits,k=ASKS[w.kind]||ASKS.other,plan=w.kind==='danger'&&h.step==='plan',hd=w.kind==='danger'&&!plan?'Fixed, and waits for your yes':k[2];
 var why=w.text.split('. Waits for you: ');
 return '<div class="wc '+k[1]+'" data-k="'+f.id+'"><div class="hd">'+ic(k[0],15)+hd+'</div><h3>'+esc(f.title.split('\n')[0])+'</h3><p>'+esc(cut(why[0],320))+(why[1]?'<br><b>'+esc(cut(why[1].charAt(0).toUpperCase()+why[1].slice(1),320))+'</b>':'')+'</p><div class="acts">'+
 '<button type="button" class="btn sm'+(plan?'':' pri')+'" data-card="'+esc(h.project+'/'+h.task)+'">'+(plan?'Look at the plan':'Open the card')+'</button>'+
 (plan?'<button type="button" class="btn sm pri" data-accept="'+f.id+'">Accept the plan</button>':'')+
 (h.ticket&&/^https:\/\//.test(h.ticket.url)?'<a class="btn sm" target="_blank" rel="noreferrer" href="'+esc(h.ticket.url)+'">Ticket '+num(h.ticket.url)+'</a>':'')+
 '<button type="button" class="btn sm ghost" data-leave="'+f.id+'">'+(S.leave===f.id?'Sure? Its card is dropped':w.kind==='danger'?'Do not fix':'Leave it as it is')+'</button><button type="button" class="btn sm ghost" data-open="'+f.id+'">Details</button></div></div>';}
function cut(s,n){return s.length>n?s.slice(0,n-1)+'…':s;}
function turns(st){var L=st.limits,n=healing().today||0;return (L.healers===1?'one healer':L.healers+' healers')+' at a time, '+n+' of '+L.perDay+' today'+(L.autoFix===false?'. Auto fix is off: no new healer starts':healing().why&&healing().why!=='another healer is at work'?'. None starts now: '+healing().why:'');}
/* Next to "New healers a day": the switch over it, which keeps the limit. */
function autoFixRow(st){var on=st.limits.autoFix!==false;return '<span>Auto fix</span><span class="pt-on"><button type="button" class="sw'+(on?' on':'')+'" role="switch" aria-checked="'+on+'" aria-label="Auto fix" data-autofix="'+(on?'off':'on')+'"></button>'+(on?'On':'Off')+'</span><span class="h">'+(on?'Off starts no new healer. Healers already at work finish, and the limit below is kept.':'No new healer starts, also not one you ask for: it waits in line. Healers already at work finish. The limit below is kept for when it is on again.')+'</span>';}
var ORDER={fixing:0,merged:1,fault:2,seen:3};
/* The build this Mac runs, and the way back from it. */
function macHtml(st){var u=st.update,m=S.data.mac;if(!u||!m)return '';
 return '<div class="mac'+(u.is==='stopped'?' w':'')+'">'+ic('sys',15)+'<span><b>'+esc(m.runs)+'</b> '+esc(m.more)+'</span>'+
 (u.is==='stopped'&&/-dev\.g/.test(u.version)?'<button type="button" class="btn sm" data-updates="on">'+ic('play',13)+'Update again</button>':'')+
 (u.before?'<button type="button" class="btn sm ghost" data-back>'+ic('roll',13)+'Go back to '+esc(m.back)+'</button>':'')+'</div>';}
function listHtml(){var all=S.data.faults,st=S.data.status,at=function(){var a=[].slice.call(arguments);return all.filter(function(f){return a.indexOf(f.stand)>=0;});};
 var wait=at('waits'),open=at('fixing','merged','fault','seen').sort(function(a,b){return ORDER[a.stand]-ORDER[b.stand]||(b.id===nextId())-(a.id===nextId())||b.lastAt-a.lastAt;}),look=at('look'),healed=at('healed'),fixed=at('repaired'),shut=at('no-fault','elsewhere','left'),ig=at('ignored');
 if(S.find&&!all.length)return '<div class="offb">Nothing found for "'+esc(S.find)+'".</div>';
 return (S.find?'':macHtml(st))+(wait.length?'<div class="wait">'+wait.map(askBox).join('')+'</div>':'')+
  sec('live',heals()?'Patrol is on it':'Faults',heals()?esc(turns(st)):st.on&&healing().why?esc(healing().why):'',open.map(row).join('')||'<p class="hint">Nothing is open.</p>')+
  (look.length?sec('eye','Worth a look','no fault: the same refusal on 3 cards or more in 7 days, the same line in the log 500 times or more in a day, or a request that got no answer',look.map(row).join('')):'')+
  (heals()||healed.length?sec('check','Healed','<button type="button" class="btn sm ghost" data-report>'+ic('report',13)+'Report file</button>',healed.map(row).join('')||'<p class="hint">Nothing in this time.</p>'):'')+
  sec('check','Repaired by script','',fixed.map(row).join('')||'<p class="hint">Nothing in this time.</p>')+
  (shut.length?sec('x','Ended without a fix','',shut.map(row).join('')):'')+
  (ig.length?sec('x','Ignored','they come back when they get worse',ig.map(row).join('')):'');}
function limit(id,label,min,max,v,unit,says){return '<label for="'+id+'">'+label+'</label><span><input class="in" id="'+id+'" data-limit="'+id+'" type="number" min="'+min+'" max="'+max+'" value="'+v+'">'+unit+'</span><span class="h">'+says+'</span>';}
function settingsHtml(st){return sec('hard','Limits','','<div class="kv">'+
  limit('healers','Healers at once',1,3,st.limits.healers,'','The rest wait in the list, the worst first.')+
  autoFixRow(st)+
  limit('perDay','New healers a day',0,20,st.limits.perDay,'','Every one that starts counts. 0: nothing is healed. Faults are still collected after that.')+
  limit('every','Look for hanging work every',5,240,st.everyMinutes,' min','Everything else is seen within a minute.')+
  (st.update&&['release','not-npm'].indexOf(st.update.is)<0?'<span>Update by itself</span><button type="button" class="sw'+(st.updates?' on':'')+'" role="switch" aria-checked="'+!!st.updates+'" aria-label="Update by itself" data-updates="'+(st.updates?'off':'on')+'"></button><span class="h">To the newest develop: at once when the daemon stays the same, else at a quiet moment and at most once in 4 hours. A build that does not run is taken back.</span>':'')+
  '</div><p class="hint">The switch and these limits are yours. An agent changes them only with your words.</p>')+
  sec('hand','What always waits for you','one of these is enough','<ol class="dl8">'+DANGERS.map(function(d){return '<li>'+esc(d)+'</li>';}).join('')+'</ol>');}
function askHtml(){return S.back?'<div class="q"><div class="who">'+ic('hand',13)+'Go back to '+esc(S.back.to)+'?</div><p>'+esc(S.back.says)+'</p><div><button type="button" class="btn sm pri" data-back-yes>Go back</button> <button type="button" class="btn sm ghost" data-back-no>Keep this build</button></div></div>':S.sure?'<div class="q"><div class="who">'+ic('hand',13)+'Switch Patrol off?</div><p>'+esc(S.sure)+'</p><div><button type="button" class="btn sm pri" data-off>Switch off, and to Manual</button> <button type="button" class="btn sm ghost" data-keep>Keep it on</button></div></div>':'';}
function draw(){
 if(!S.data)return;var st=S.data.status,faults=S.view==='faults';
 put('top',topHtml(st));put('ask',askHtml());
 $('parts').hidden=!(faults&&st.on);put('parts',partsHtml(st));
 $('bar').hidden=!faults;
 var key=S.when+'|'+(S.when==='range');if(drawn.barKey!==key){drawn.barKey=key;drawn.bar=undefined;put('bar',barHtml());}
 $('says').textContent=says();
 if(!faults){if(drawn.view!=='settings'){drawn.view='settings';drawn.list=undefined;}var ae=document.activeElement,held=ae&&$('list').contains(ae),sw=held&&['data-updates','data-autofix'].filter(function(a){return ae.hasAttribute(a);})[0];if((!held||ae.tagName!=='INPUT')&&put('list',settingsHtml(st))&&sw)document.querySelector('.kv ['+sw+']').focus();return;}
 drawn.view='faults';
 put('list',(st.on?'':'<div class="offb">Patrol is off. Faults are not collected, repaired or healed. What was collected stays.</div>')+listHtml());
}
function whatHappens(f){return f.title===f.title.split('\n')[0]?'':'<dt>What happens</dt><dd>'+esc(f.title)+'</dd>';}
function healRows(f,d){var h=f.heal,o='';if(!h)return '';
 if(h.waits)o+='<dt>Waits</dt><dd>'+esc(h.waits.text)+'</dd>';
 if(h.cause)o+='<dt>Cause</dt><dd>'+esc(h.cause.title)+(h.cause.text?'<details><summary>What was found</summary><div class="ev">'+esc(h.cause.text)+'</div></details>':'')+'</dd>';
 if(h.verdict)o+='<dt>Fix</dt><dd>'+(h.verdict.danger?'Dangerous: '+esc(h.verdict.danger):'Safe: '+esc(h.verdict.safe))+(h.merged&&h.merged.fix?'<br>'+esc(h.merged.fix):'')+'</dd>';
 if(d.undo)o+='<dt>Undo</dt><dd>'+esc(d.undo)+'</dd>';
 if(h.end)o+='<dt>Ended</dt><dd>'+esc(h.end.text)+'</dd>';
 return o;}
function canHeal(f){return heals()&&['fault','seen','look','repaired','no-fault','elsewhere','left','healed'].indexOf(f.stand)>=0&&!(f.heal&&f.heal.asked);}
function drawerHtml(){var d=S.detail;if(!S.open||!d||d.fault.id!==S.open)return '';var f=d.fault;
 return '<div class="scrim" data-close><aside class="drawer" tabindex="-1" role="dialog" aria-label="Fault"><button type="button" class="x" data-close aria-label="Close">'+ic('x',18)+'</button><div class="dh"><span class="b">'+f.id+'</span>'+tags(f,1)+'</div><h2>'+esc(f.title.split('\n')[0])+'</h2>'+
 (hasRoad(f)?'<div class="droad">'+roadHtml(f)+'</div>':'')+'<dl>'+whatHappens(f)+healRows(f,d)+'<dt>Kind</dt><dd>'+esc(f.kind)+(f.place?' in '+esc(f.place):'')+'</dd><dt>First</dt><dd>'+esc(when(f.firstAt))+'</dd><dt>Last</dt><dd>'+esc(when(f.lastAt))+'</dd>'+(f.ignored?'<dt>Ignored</dt><dd>'+esc(f.ignored.why)+'</dd>':'')+'</dl>'+
 '<div class="sub2">Evidence <small class="lbl">stays on this Mac; a ticket gets only what its healer wrote for it</small></div>'+(d.evidence.map(function(e){var t=[when(e.at)+(e.version?'  v'+e.version:'')+(e.project?'  '+e.project:''),e.what].concat(e.error&&e.error.stack?[e.error.stack]:[],e.lines||[]);return '<div class="ev">'+esc(t.join('\n'))+'</div>';}).join('')||'<p class="hint">None.</p>')+
 '<div class="sub2">What happened</div><ul class="steps">'+f.history.concat(f.heal?f.heal.history:[]).sort(function(a,b){return a.at-b.at;}).map(function(h){return '<li><i></i><span>'+esc(when(h.at)+' '+h.text)+'</span></li>';}).join('')+'</ul>'+
 '<div class="acts">'+(f.heal&&f.heal.task?'<button type="button" class="btn sm" data-card="'+esc(f.heal.project+'/'+f.heal.task)+'">'+ic('plan',13)+'Card</button>':'')+(canHeal(f)?'<button type="button" class="btn sm pri" data-heal="'+f.id+'">'+ic('play',13)+'Heal this next</button>':'')+'<button type="button" class="btn sm" data-evidence="'+f.id+'">'+ic('folder',13)+'Evidence</button>'+(f.state==='ignored'||hasRoad(f)&&f.heal?'':'<input id="why" placeholder="Why ignore it?" aria-label="Why ignore it"><button type="button" class="btn sm ghost" data-ignore="'+f.id+'">Ignore</button>')+'</div></aside></div>';}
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
 if(S.leave&&!q('data-leave')){S.leave=null;draw();}
 if(v=q('data-open')){S.open=v;S.detail=null;return detail();}
 if(v=q('data-evidence'))return act('evidence',{fault:v}).then(done);
 if(v=q('data-card')){if(window.parent!==window&&window.parent.sqGo)return window.parent.sqGo('panel:planner',v);return say('The card is '+v+' on the board of the dashboard.');}
 if(v=q('data-heal'))return act('heal',{fault:v}).then(done);
 if(v=q('data-accept'))return act('accept',{fault:v}).then(done);
 if(v=q('data-leave')){if(S.leave!==v){S.leave=v;return draw();}S.leave=null;draw();return act('leave',{fault:v}).then(done);}
 if(q('data-report'))return act('report').then(done);
 if(v=q('data-ignore'))return act('ignore',{fault:v,why:$('why').value}).then(done);
 if(t.closest('.drawer')&&!t.closest('.x'))return;
 if(q('data-close')){S.open=null;return drawer();}
 if(v=q('data-when')){S.when=v;draw();return load();}
 if(v=q('data-view')){S.view=v;drawn.list=undefined;return draw();}
 if(q('data-run')){S.running=(S.data.status.lastRun||{}).at||1;draw();return act('run').then(function(r){if(!r.ok){S.running=0;say(r.message);draw();}});}
 if(q('data-sw')){var on=!S.data.status.on;return act('switch',{on:on}).then(function(r){if(!r.ok&&r.open){S.sure=r.message;return draw();}done(r);});}
 if(v=q('data-updates'))return act('set',{updates:v==='on'}).then(function(r){drawn.list=undefined;done(r);});
 if(v=q('data-autofix'))return act('set',{autoFix:v==='on'}).then(function(r){drawn.list=undefined;done(r);});
 if(q('data-back')){S.back={to:S.data.mac.back,says:'It is swapped in from the folder beside the installed one, and nothing is updated by itself any more until you say so.'};return draw();}
 if(q('data-back-yes')){var sure=!!S.back.sure;return act('back',{confirm:sure}).then(function(r){if(!r.ok&&r.open){S.back.says=r.message;S.back.sure=1;return draw();}S.back=null;draw();done(r);});}
 if(q('data-back-no')){S.back=null;return draw();}
 if(q('data-off')){S.sure=null;draw();return act('switch',{on:false,confirm:true}).then(done);}
 if(q('data-keep')){S.sure=null;return draw();}
});
var typing;
document.addEventListener('input',function(e){if(e.target.id==='find'){S.find=e.target.value;$('says').textContent=says();clearTimeout(typing);typing=setTimeout(load,200);}});
/* the other end follows, so the range is never longer than 30 days or upside down */
document.addEventListener('change',function(e){var id=e.target.id,v=e.target.value;
 if(e.target.getAttribute('data-limit')){var set={};if(v===''||!e.target.checkValidity()){say('A whole number from '+e.target.min+' to '+e.target.max+'.');e.target.value=(id==='every'?S.data.status.everyMinutes:S.data.status.limits[id]);return;}set[id]=Number(v);return act('set',set).then(function(r){if(!r.ok)drawn.list=undefined;done(r);});}
 if((id!=='from'&&id!=='to')||!v)return;if(v>NOW)v=NOW;S[id]=v;
 if(id==='from'){if(S.to<v)S.to=v;if(S.to>plus(v,29))S.to=plus(v,29);}else{if(S.from>v)S.from=v;if(S.from<plus(v,-29))S.from=plus(v,-29);}
 $('from').value=S.from;$('to').value=S.to;load();});
document.addEventListener('keydown',function(e){if(e.key==='Escape'){S.open=null;drawer();}});
/* The dashboard asks before it reloads the whole page. */
globalThis.sqHeld=function(){var a=document.activeElement;return !!(S.open||S.sure||S.back||S.find||S.running||S.view!=='faults'||S.when!=='day'||(a&&a.tagName==='INPUT'));};
/* The board opens a fault here by the address: #f-… */
var h0=/^#(f-[0-9a-f]{10})$/.exec(location.hash);if(h0)S.open=h0[1];
load().then(detail);setInterval(function(){if(!document.hidden){load();}},3000);
`;
