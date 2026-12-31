// t63: the Report view of the Planner page: the last run of automatic mode, the runs of the last 30 days, and one run in
// full in the drawer. Plain text to the build, like client-auto.ts. It has the look of the Patrol tab (packages/patrol).
export const REPORT_SCRIPT = String.raw`
// ── the report ──
/* The look of the Patrol tab: numbers, a bar, what waits, one line per card, and earlier runs that open in a drawer. */
var WHERE={yes:function(w){return whereB('good','check',w.has+' of '+w.of);},part:function(w){return whereB('warn','clock',w.has+' of '+w.of);},no:function(w){return whereB('warn','clock','0 of '+w.of);},unknown:function(){return whereB('','hand','not known');}};
function whereB(c,i,t){return '<span class="b '+c+'">'+ic(i,12)+t+'</span>';}
function readReport(){if(S.view!=='report'||!M||!M.groups.length)return Promise.resolve();var s=V.group;
 return get('report/'+encodeURIComponent(s)).then(function(r){S.reports[s]=r;render();},function(e){S.reports[s]={error:e.message};render();});}
function sumOf(G,k){return G.reduce(function(n,g){return n+(g[k]||[]).length;},0);}
function lasted(r){var m=Math.round(((r.endedAt||S.now)-r.startedAt)/60000);return m<60?m+' min':Math.floor(m/60)+' h '+(m%60)+' min';}
function runName(r){return 'The run of '+whenAt(r.startedAt);}
function rowHtml(cls,icon,open,title,badges,right){return '<button type="button" class="fr '+cls+'"'+open+'><span class="fic">'+ic(icon,19)+'</span><span><span class="t">'+title+'</span><span class="m">'+badges+'</span></span><span class="when">'+right+'</span></button>';}
function bdg(cls,t){return '<span class="b '+cls+'">'+t+'</span>';}
function prB(x,link){if(!x.pr)return '';var u=link&&safeUrl(x.pr.url),t=ic('pr',12)+(x.pr.number?'#'+x.pr.number:'PR')+' '+esc(x.pr.state);
 return u?'<a target="_blank" rel="noreferrer" href="'+esc(u)+'" class="b k pr '+esc(x.pr.state)+'">'+t+'</a>':bdg('k pr '+esc(x.pr.state),t);}

/** The numbers of a run, as pills or as badges. */
function runPills(n){return [['g',n.done,'done'],['gr',n.decided,n.decided===1?'choice made for you':'choices made for you'],['w',n.waits,n.waits===1?'waits for you':'wait for you'],['bl',n.rest,'at work or to come'],['o',n.unchecked,'not fully checked']].concat(n.followUps?[['w',n.followUps,n.followUps===1?'follow-up open':'follow-ups open']]:[]).map(function(p){return '<span class="part '+(p[1]?p[0]:'o')+'"><i></i><b>'+p[1]+'</b> '+p[2]+'</span>';}).join('');}
function nOf(G){var n={};['done','decided','waits','rest','unchecked','redone','followUps'].forEach(function(k){n[k]=sumOf(G,k);});return n;}

/** One line per card of a goal in the run: how it stands, and what happened to it as badges. */
function cardRows(g){var has=function(k,x){return (g[k]||[]).filter(function(y){return y.project===x.project&&y.id===x.id;});};
 function line(x,cls,icon,first,right){var choices=has('decided',x).filter(function(d){return d.plan===undefined;}).length,back=has('redone',x)[0],un=has('unchecked',x)[0];
  return rowHtml(cls,icon,M.by[x.project+'/'+x.id]?' data-showc="'+esc(x.project+'/'+x.id)+'"':' disabled','<small>'+esc(x.id)+'</small>'+esc(x.title),
   first+prB(x)+(choices?bdg('k auto',plural(choices,'choice')+' made for you'):'')+(back&&back.sentBack?bdg('warn','sent back '+plural(back.sentBack,'time')):'')+(un?'<span class="b soft" title="'+esc(un.says)+'">not fully checked</span>':'')+(has('patrol',x).length?bdg('','Patrol helped'):''),right);}
 return g.done.map(function(x){return line(x,'g','check',bdg('good','done'),x.at?whenAt(x.at):'');}).concat(
  g.waits.map(function(x){return line(x,'w','hand',bdg('warn','waits for you'),'');}),
  g.rest.map(function(x){return line(x,'bl',/^at work|its steps/.test(x.says)?'play':'clock','<span class="b">'+esc(x.says)+'</span>','');}),
  g.live&&g.live.id&&!has('waits',g.live).length?[line(g.live,{holds:'g',partly:'w','does not hold':'c'}[g.live.result]||'o','live',bdg('','live check of the whole goal')+liveFound(g.live),'')]:[],
  (g.followUps||[]).map(function(x){return line(x,'w','flag',bdg('warn','follow-up')+'<span class="b">'+esc(x.says)+'</span>','');}),
  (g.filed||[]).filter(function(x){return !['done','waits','rest','followUps'].some(function(k){return has(k,x).length;});}).map(function(x){return rowHtml('o','plus',M.by[x.project+'/'+x.id]?' data-showc="'+esc(x.project+'/'+x.id)+'"':' disabled','<small>'+esc(x.id)+'</small>'+esc(x.title),bdg('','new card, '+esc(x.says)),'');})).join('')||'<p class="hint">Nothing happened in it.</p>';}
function goalHead(g){return '<div class="rgoal"><span class="num">'+esc(g.id)+'</span>'+esc(g.text)+(g.state==='open'?'':bdg(g.state==='reached'?'good':'',esc(g.state)))+(g.live&&g.live.result?foundB(g.live.result,'live check: '):'')+(g.check&&g.check.verdict?bdg('','goal check: '+esc(g.check.verdict)):'')+'</div>';}

/** An earlier run as one line. */
function runRow(x){var r=x.run,n=x.n,on=!r.endedAt;
 return rowHtml(on?'bl':n.waits?'w':n.done?'g':'o',on?'play':n.waits?'hand':n.done?'check':'clock',' data-run="'+r.startedAt+'"',x.goals.map(function(g){return '<small>'+esc(g.id)+'</small>'+esc(g.text);}).join('<br>')||'No goal had anything to do',
  (on?bdg('k run','it goes on'):'')+(n.done?bdg('good',plural(n.done,'card')+' done'):'')+(n.decided?bdg('k auto',plural(n.decided,'choice')+' made for you'):'')+(n.waits?bdg('warn',n.waits+(on?' wait':' waited')+' for you'):'')+(n.redone?bdg('','sent back'):'')+(n.unchecked?bdg('soft',n.unchecked+' not fully checked'):'')+x.goals.filter(function(g){return g.found;}).map(function(g){return foundB(g.found,'live check: ');}).join('')+(x.goals.some(function(g){return g.live&&!g.found;})?bdg('','live check of the whole goal'):'')+x.goals.filter(function(g){return g.check;}).map(function(g){return bdg('','goal check: '+esc(g.check));}).join(''),esc(whenAt(r.startedAt))+'<br>'+lasted(r));}

function rday(n){return addDay(dayOf(S.now),n);}
/** The chosen range; until one is chosen it is all that is kept, and it moves with the day. */
function range(){var a=rday(-29);return {rfrom:S.rfrom>a?S.rfrom:a,rto:S.rto||rday(0)};}
function runsShown(R){var q=S.rq.trim().toLowerCase(),t=S.rwhen==='day'?[rday(0),rday(0)]:S.rwhen==='week'?[rday(-6),rday(0)]:[range().rfrom,range().rto];
 return R.runs.filter(function(x){if(q)return x.goals.concat(x.cards).some(function(c){return (c.id+' '+(c.text||c.title)).toLowerCase().indexOf(q)>=0;});
  var d=dayOf(x.run.startedAt);return x.run.startedAt!==R.last.run.startedAt&&d>=t[0]&&d<=t[1];});}
function reportBar(){return '<div class="fbar" data-k="rep:bar"><label class="find">'+ic('funnel',15)+'<input id="rfind" type="search" placeholder="Search all runs: goal, card, number" aria-label="Search runs" autocomplete="off" data-v="'+esc(S.rq)+'" value="'+esc(S.rq)+'"></label>'+
 '<div class="seg" role="group" aria-label="Which runs">'+[['day','Today'],['week','7 days'],['range','Range']].map(function(w){return '<button type="button" class="'+(S.rwhen===w[0]?'on':'')+'" aria-pressed="'+(S.rwhen===w[0])+'" data-rwhen="'+w[0]+'">'+w[1]+'</button>';}).join('')+'</div>'+
 (S.rwhen==='range'?'<span class="rng">'+['rfrom','rto'].map(function(k){return '<input type="date" id="'+k+'" aria-label="'+(k==='rfrom'?'From':'To')+'" min="'+rday(-29)+'" max="'+rday(0)+'" data-v="'+range()[k]+'" value="'+range()[k]+'">';}).join(' to ')+'</span>':'')+
 '<span class="lbl">'+(S.rq.trim()?'Searches the last 30 days.':S.rwhen==='range'?'Runs are kept for 30 days.':'The last run always shows.')+'</span></div>';}

function reportHtml(){var R=S.reports[V.group];
 if(!R)return '<p class="lbl">Reading the report.</p>';if(R.error)return '<p class="lbl">'+esc(R.error)+'</p>';
 if(!R.last)return '<div class="later"><h2>There was no run yet</h2><p>After a run of Automatic this page says what was done, what was decided for you and what waits for you.</p></div>';
 var L=R.last,r=L.run,G=L.goals,q=S.rq.trim(),runs=runsShown(R);
 function sec(k,icon,title,right,body){return '<section class="sec" data-k="rep:'+k+'"><h2>'+ic(icon,17)+title+'<span class="r lbl">'+right+'</span></h2>'+body+'</section>';}
 if(q)return '<div class="pt-wrap">'+reportBar()+(runs.length?sec('found','report','Runs found',plural(runs.length,'run'),runs.map(runRow).join('')):'<div class="offb">No run of the last 30 days has "'+esc(q)+'" in a goal or a card.</div>')+'</div>';
 var boxes=G.map(function(g){return g.waits.map(function(x){return '<div class="wc" data-k="wc:'+esc(x.project+'/'+x.id)+'"><div class="hd">'+ic('hand',14)+'Waits for you<span class="b">'+esc(g.id)+'</span></div><h3>'+esc(x.id)+' '+esc(x.title)+'</h3><p>'+esc(x.says)+'</p><div class="acts">'+(M.by[x.project+'/'+x.id]?'<button type="button" class="btn sm pri" data-showc="'+esc(x.project+'/'+x.id)+'">Open the card</button>':'')+(x.where?'<span class="lbl">Answer in '+esc(x.where)+'</span>':'')+'</div></div>';}).join('');}).join('');
 return '<div class="pt-wrap"><div class="parts" data-k="rep:parts">'+runPills(nOf(G))+'</div>'+reportBar()+(boxes?'<div class="wait" data-k="rep:wait">'+boxes+'</div>':'')+
  sec('last',r.endedAt?'report':'play',esc(runName(r)),(r.endedAt?'to '+esc(whenAt(r.endedAt)):'it goes on')+', '+lasted(r)+' <button type="button" class="btn sm" data-run="'+r.startedAt+'">'+ic('doc',13)+'Whole report</button>',
   G.map(function(g){return goalHead(g)+cardRows(g);}).join('')||'<p class="hint">No goal of the run had anything to do.</p>')+
  sec('runs','clock','Earlier runs',runs.length?plural(runs.length,'run'):'',runs.map(runRow).join('')||'<p class="hint">None in this time.</p>')+'</div>';}

// ── one run in full, in the drawer ──
function openRun(at){if(!S.run)openLayer();S.run=at;render();var d=document.querySelector('.drawer');if(d)d.focus({preventScroll:true});readRun();}
function readRun(){if(!S.run||!M)return Promise.resolve();var s=V.group,k=s+'/'+S.run;
 return get('report/'+encodeURIComponent(s)+'/'+S.run).then(function(r){S.runs[k]=r;render();},function(e){if(!S.runs[k])S.runs[k]={error:e.message};render();});}
function runHtml(){var R=S.runs[V.group+'/'+S.run];
 if(!R||R.error||!R.run)return side('Run report','<h2>The run</h2><p class="desc">'+(R?esc(R.error||'This run is not kept any more.'):'Reading the report.')+'</p>','','run:'+S.run);
 function p(t){return t?'<p>'+esc(t)+'</p>':'';}
 function part(name,c,rows){return rows.length?'<div class="rsec" style="--c:'+c+'"><i></i>'+name+'</div>'+rows.join(''):'';}
 function row(x,more){var c=M.by[x.project+'/'+x.id];return '<div class="ri"><div class="hd"><span class="num">'+esc(x.id)+'</span><b'+(c?' class="opens" data-openc="'+esc(x.project+'/'+x.id)+'" tabindex="0"':'')+'>'+esc(x.title)+'</b>'+prB(x,1)+'</div>'+more+'</div>';}
 var r=R.run,G=R.goals,n=nOf(G);
 return side('Run report','<div class="dh">'+bdg(r.endedAt?'':'k run',r.endedAt?'ended':'it goes on')+(n.done?bdg('good',plural(n.done,'card')+' done'):'')+(n.decided?bdg('k auto',plural(n.decided,'choice')+' made for you'):'')+(n.waits?bdg('warn',n.waits+' for you'):'')+'</div><h2>'+esc(runName(r))+'</h2>',
  '<dl class="rows"><dt>From</dt><dd>'+esc(whenAt(r.startedAt))+(r.endedAt?' to '+esc(whenAt(r.endedAt)):'')+', '+lasted(r)+'</dd><dt>'+(G.length===1?'Goal':'Goals')+'</dt><dd>'+(G.map(function(g){return '<span class="num">'+esc(g.id)+'</span> '+esc(g.text);}).join('<br>')||'None had anything to do.')+'</dd>'+(r.report?'<dt>File</dt><dd class="mono">'+esc(r.report)+'</dd>':'')+((R.pauses||[]).length?'<dt>Pauses</dt><dd>'+R.pauses.map(esc).join('<br>')+'</dd>':'')+'</dl>'+
  (R.rebuilt?'<div class="q soft"><div class="who">'+ic('clock',13)+'Put together afterwards</div><p>This run is from before runs were kept. What waited for you then is not known.</p></div>':'')+
  G.map(function(g){var lc=g.live&&g.live.id&&M.by[g.live.project+'/'+g.live.id];return '<div class="rg" data-k="run:'+esc(g.id)+'">'+goalHead(g)+(g.note?'<p class="hint">'+esc(g.note)+'</p>':'')+
   part('Waiting for you','var(--warn)',g.waits.map(function(x){return row(x,p(x.says)+(x.where?'<p>Answer in '+esc(x.where)+'</p>':''));}))+
   part('Follow-ups, left open','var(--warn)',(g.followUps||[]).map(function(x){return row(x,p(x.says));}))+
   part('Done','var(--good)',g.done.map(function(x){return row(x,p(x.did));}))+
   part('Decided for you','var(--f-records)',g.decided.map(function(x){return row(x,x.plan!==undefined?p('Its plan was accepted'+(x.review?' after a review by '+x.review:'')+': '+x.plan):'<dl><dt>The choice</dt><dd>'+esc(x.choice)+'</dd><dt>Picked</dt><dd>'+esc(x.picked)+'</dd><dt>Why</dt><dd>'+esc(x.why)+'</dd>'+(x.undo?'<dt>Undo</dt><dd>'+esc(x.undo)+'</dd>':'')+'</dl>');}))+
   part('Failed and sent back','var(--warn)',(g.redone||[]).map(function(x){return row(x,p(x.sentBack?'Sent back '+plural(x.sentBack,'time')+'.':'Not sent back.')+x.what.map(p).join(''));}))+
   part('Cards the sessions filed','var(--f-plans)',(g.filed||[]).map(function(x){return row(x,p(x.says));}))+
   part(r.endedAt?'Not started, or still at work':'At work, or still to come','var(--f-plans)',g.rest.map(function(x){return row(x,p(x.says));}))+
   part('Not checked','var(--f-unsorted)',g.unchecked.map(function(x){return row(x,p(x.says));}))+
   part('Patrol','var(--f-short)',(g.patrol||[]).map(function(x){return row(x,p(x.says));}))+
   part('Live check of the whole goal',{holds:'var(--good)',partly:'var(--warn)','does not hold':'var(--crit)'}[g.live&&g.live.result]||'var(--f-unsorted)',g.live?[(g.live.id?row:function(_,h){return '<div class="ri">'+h+'</div>';})(g.live,(liveFound(g.live)?'<div class="bd">'+liveFound(g.live)+'</div>':'')+p(g.live.says)+(g.live.evidence?'<p>Evidence: '+(lc&&lc.live?liveB(lc,'open the report'):'<span class="mono">'+esc(g.live.evidence)+'</span>')+'</p>':''))]:[])+
   (g.where?part('Where the work is, looked up '+whenAt(g.where.at),'var(--f-records)',g.where.rows.map(function(w){return '<div class="ri"><div class="hd"><b>'+esc(w.what)+'</b>'+WHERE[w.state](w)+'</div>'+p(w.says)+'</div>';})):'')+
   part('Goal check, read by an agent','var(--f-plans)',g.check?['<div class="ri">'+(g.check.verdict?'<div class="hd"><b>'+esc(g.check.verdict)+'</b></div>':'')+p(g.check.text)+'</div>']:[])+
   (g.state==='open'?'<p class="yours">The goal is not marked reached: that is yours.</p>':'')+'</div>';}).join(''),'run:'+S.run);}
/** The other end follows, so the range is never upside down or longer than the 30 days that are kept. */
var rangeT=0;
function setRange(t,left){clearTimeout(rangeT);rangeT=0;var id=t.id,v=t.value,R=range(),o=id==='rfrom'?'rto':'rfrom';if(!v||v<'2000'){if(left)t.value=R[id];return;}if(v===R[id])return;if(v>rday(0))v=rday(0);if(v<rday(-29))v=rday(-29);
 S[id]=v;if(id==='rfrom'?R[o]<v:R[o]>v)S[o]=v;render();t.value=v;}
`;
