// #1269: what the board shows and where, as plain functions for the browser: no DOM, no clock of their own.
// Plain text to the build, like the Documents page's script; the tests run it as it is.
export const VIEW_SCRIPT = String.raw`
var COLS=[['backlog','Backlog','inbox'],['planning','Planning','pen'],['progress','In progress','play'],['waiting','Waiting for you','hand'],['done','Done','check']];
var WHEN=[['follow','Same as the board'],['today','Today'],['week','This week'],['month','This month'],['any','Any time']];
var HZ=[['day','Today','var(--f-work)'],['week','This week','var(--f-plans)'],['month','This month','var(--f-know)']];
var WAIT={question:0,dialog:0,plan:1,workflow:1,lost:2,'gave-up':2,finished:3};

function keyOf(c){return c.project+'/'+c.id;}
function pad(n){return(n<10?'0':'')+n;}
function dayOf(ms){var d=new Date(ms);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
function noon(day){var p=day.split('-');return new Date(+p[0],p[1]-1,+p[2],12);}
function days(from,to){return Math.round((noon(to)-noon(from))/864e5);}
function addDay(day,n){var d=noon(day);d.setDate(d.getDate()+n);return dayOf(d.getTime());}
/** Steps of the project run for it, before review or of Done: it stands in the column it moves to and is not there yet. With more, its session is at work again and they hold (#1318). */
function going(c){return !!c.finishing&&!c.more;}
/** On its way to another column, with no step stopped: such a card does not count in the column yet. */
function moving(c){var r=c.setup||(!c.more&&c.finishing);return !!r&&!r.steps.some(function(s){return s.state==='failed';});}
function ended(c){return (c.column==='done'&&!going(c))||c.column==='dropped';}

/** The data of one read, with what the page looks up all the time. */
function model(data){
  var m={data:data,board:data.board,events:data.events,ends:data.ends,starts:data.starts,by:{},kids:{},gone:{},scope:{},groups:[]};
  data.board.projects.forEach(function(p){
    m.scope[p.name]=p.scope;
    var g=m.groups.filter(function(x){return x.id===p.scope;})[0];
    if(!g)m.groups.push(g={id:p.scope,name:p.scope.slice(p.scope.indexOf(':')+1),projects:[]});
    g.projects.push(p.name);
  });
  data.board.tasks.forEach(function(c){m.by[keyOf(c)]=c;if(c.parent)(m.kids[c.project+'/'+c.parent]=m.kids[c.project+'/'+c.parent]||[]).push(c);});
  Object.keys(m.kids).forEach(function(k){var all=m.kids[k].sort(byStep);m.gone[k]=all.filter(function(s){return s.column==='dropped';});m.kids[k]=all.filter(function(s){return s.column!=='dropped';});});
  return m;
}
/** 2.1 before 2.2 before 10; a child without a step comes last. */
function byStep(a,b){
  if(!a.step||!b.step)return (a.step?0:1)-(b.step?0:1);
  var x=a.step.split('.'),y=b.step.split('.');
  for(var i=0;i<Math.max(x.length,y.length);i++){var d=(parseFloat(x[i])||0)-(parseFloat(y[i])||0);if(d)return d;}
  return 0;
}
function kidsOf(m,c){return m.kids[keyOf(c)]||[];}
function goneOf(m,c){return m.gone[keyOf(c)]||[];}
function parentOf(m,c){return c.parent?m.by[c.project+'/'+c.parent]:undefined;}
function goalById(m,scope,id){return m.board.goals.filter(function(g){return g.id===id&&g.scope===scope;})[0];}
/** The goal a card shows: a goal that was let go or deleted is not one. */
function goalOf(m,c){var g=c.goalId&&goalById(m,m.scope[c.project],c.goalId);return g&&(g.state==='open'||g.state==='reached')?g:undefined;}
function goalsIn(m,scope,horizon){return m.board.goals.filter(function(g){return g.scope===scope&&g.horizon===horizon&&(g.state==='open'||(g.state==='reached'&&g.daysLeft>=0));});}
/** #1342: the phase that is the operator's to start; the first one of a plan is no news. */
function nextPhase(g){return g.state==='open'?(g.phases||[]).filter(function(p){return p.state==='ready'&&p.n>1;})[0]:undefined;}
/** The phase of a goal's own card. */
function phaseOf(m,c){var g=!c.parent&&goalOf(m,c);return g?parseInt(c.step,10)||0:0;}
/** t87: what the work of a goal left open: cards that a review or its live check filed. Not its work, unless they are moved into it. */
function followUpsOf(m,g){return m.board.tasks.filter(function(c){return !c.parent&&c.followUp&&c.followUp.goal===g.id&&m.scope[c.project]===g.scope&&c.goalId!==g.id&&c.column!=='dropped';}).sort(function(a,b){return (ended(a)||!!a.goalId)-(ended(b)||!!b.goalId)||a.createdAt-b.createdAt;});}
/** Those the operator has not decided about: neither done nor in another goal. */
function openFollowUps(m,g){return followUpsOf(m,g).filter(function(c){return !ended(c)&&!c.goalId;});}
function linkedTo(m,g){return m.board.tasks.filter(function(c){return !c.parent&&c.goalId===g.id&&m.scope[c.project]===g.scope;});}

function waitingKids(m,c){return ended(c)?[]:kidsOf(m,c).filter(function(s){return s.waiting;});}
/** With "Parents only" a parent stands for its children: what one of them waits for moves it as its own reason would. */
function columnOf(m,c,v){return !v.kids&&!c.parent&&waitingKids(m,c).some(function(s){return (STAYS[c.stage]||[]).indexOf(s.waiting.kind)<0;})?'waiting':c.column;}
/** Why a card on the screen needs the operator: its own reason, or the first one of the children it stands for. */
function reasonOf(m,c,v,o){return c.waiting||(v.kids||o.goal||o.q?undefined:waitingKids(m,c).map(function(s){return s.waiting;}).sort(byWait)[0]);}
function byWait(a,b){return WAIT[a.kind]-WAIT[b.kind]||a.since-b.since;}
/** A child whose parent is over has nobody to stand for it. */
function standsAlone(m,c){var p=parentOf(m,c);return c.waiting&&(!p||ended(p));}

function starting(c){return !!c.setup;}
function ownFilter(col,v){var f=v.colf[col];return f&&f!=='follow'?f:'';}
function filterOf(col,v){return ownFilter(col,v)||(col==='waiting'?'any':v.when);}
function inWhen(m,c,w){
  if(w==='any')return true;
  if(ended(c)){var d=dayOf(c.endedAt||c.updatedAt);return d>=(w==='today'?m.board.today:m.starts[w]);}
  return !!c.due&&c.due<=(w==='today'?m.board.today:m.ends[w]);
}
/** Does a card match what was typed? "36", "t36" and "#36" are card 36; anything else is looked for in the title. */
function matches(c,q){
  q=q.trim().toLowerCase();var n=/^#?t?(\d+)$/.exec(q);
  return n?c.id==='t'+n[1]:c.title.toLowerCase().indexOf(q)>=0;
}
/** The cards of a column. v: the view (group, off, when, colf, kids, dropped); o: {goal, fresh, q}. */
function cardsIn(m,col,v,o){
  var list=m.board.tasks.filter(function(c){
    var drop=c.column==='dropped';
    if(o.q)return (drop?'done':c.column)===col&&m.scope[c.project]===v.group&&matches(c,o.q);
    if(o.goal)return c.column===col&&(c.goalId===o.goal.id||(!c.goalId&&!!c.followUp&&c.followUp.goal===o.goal.id))&&m.scope[c.project]===o.goal.scope;
    if(m.scope[c.project]!==v.group||(v.off[c.project]&&!o.fresh[keyOf(c)]))return false;
    if(!v.kids&&c.parent&&!standsAlone(m,c))return false;
    if(drop?!(col==='done'&&v.dropped):columnOf(m,c,v)!==col)return false;
    // The board's filter hides nothing that needs the operator; only the column's own one does.
    return starting(c)||going(c)||o.fresh[keyOf(c)]||(!ownFilter(col,v)&&reasonOf(m,c,v,o))||inWhen(m,c,filterOf(col,v));
  });
  return list.sort(function(a,b){
    var x=reasonOf(m,a,v,o),y=reasonOf(m,b,v,o);
    if(x||y)return !x?1:!y?-1:byWait(x,y);
    if(col==='done')return (b.endedAt||b.updatedAt)-(a.endedAt||a.updatedAt);
    return (a.due||'9')<(b.due||'9')?-1:(a.due||'9')>(b.due||'9')?1:a.createdAt-b.createdAt;
  });
}
function waitingIn(m,group){return m.board.tasks.filter(function(c){return c.waiting&&m.scope[c.project]===group;});}
/** Cards that wait and belong in this column, and that no card on the screen shows. */
function hiddenWaiting(m,v,o,col){
  // A search is no filter that hides: what it leaves out was not asked for.
  if(o.q)return 0;
  var on={};
  cardsIn(m,col,v,o).forEach(function(c){on[keyOf(c)]=1;});
  return waitingIn(m,v.group).filter(function(c){
    // The card that shows it: itself, or the parent that stands for it.
    var s=v.kids||o.goal||!c.parent||standsAlone(m,c)?c:parentOf(m,c);
    return (o.goal?s.column:columnOf(m,s,v))===col&&!on[keyOf(s)];
  }).length;
}

/** t57: automatic mode has a fresh agent read the plan before it accepts it. */
function underReview(c){var r=c.planReview;return !!r&&c.stage==='planning'&&!!c.plan&&!c.plan.acceptedAt&&!c.more&&r.plan===c.plan.at&&(r.state==='running'||r.state==='missed');}
/** The one light: its words, its colour, and if it is alive. */
function lamp(c){
  if(c.setup){
    var f=c.setup.steps.filter(function(s){return s.state==='failed';})[0];
    return f?[f.key==='pickup'?'Cannot pick up':'Interrupted','var(--crit)']:['Being set up','var(--f-unsorted)'];
  }
  if(c.column==='done')return going(c)?['Finishing','var(--f-plans)',1]:['Done','var(--good)'];
  if(c.column==='dropped')return [c.mergedInto?'Merged':'Dropped','var(--f-unsorted)'];
  if(c.op&&c.op.what==='compact'&&!c.op.failed)return ['Compacting','var(--f-plans)',1];
  if(c.waiting){
    if(c.waiting.kind==='finished')return ['Review','var(--f-records)'];
    if(c.waiting.kind==='question'||c.waiting.kind==='dialog')return ['Needs you','var(--warn)'];
    if(c.waiting.kind==='workflow')return [c.finishing&&c.finishing.phase==='pre'?'Stopped':'Done stopped','var(--crit)'];
    if(c.waiting.kind==='parked')return ['Parked','var(--warn)'];
    if(c.waiting.kind==='gave-up')return ['Gave up','var(--crit)'];
  }
  if(underReview(c))return ['Plan in review','var(--f-plans)',1];
  if(c.finishing&&c.finishing.phase==='pre'&&!c.more)return ['Before review','var(--f-plans)',1];
  if(c.fixing&&!c.fixing.below&&!c.finished&&(c.light==='working'||c.light==='starting'))return ['Fixing','var(--warn)',1];
  if(c.question&&c.question.for==='captain')return ['Asked its captain','var(--f-plans)'];
  if(c.finished&&c.finished.for==='captain'&&c.light!=='working'&&!c.more)return ['With its captain','var(--f-records)'];
  return {none:['No session','var(--f-unsorted)'],starting:['Starting','var(--f-plans)',1],working:['Working','var(--f-plans)',1],idle:['Idle','var(--f-unsorted)'],
    needs:['Needs you','var(--warn)'],stalled:['Stalled','var(--serious)'],failed:['Failed','var(--crit)'],closed:['Closed, can resume','var(--f-tools)']}[c.light];
}
/** How a child counts in the bar of its parent. */
function childState(s){return s.column==='backlog'?'todo':s.column==='done'?'done':s.finished&&!s.more?'review':s.waiting||s.question?'blocked':'working';}

function dueText(day,today){
  var n=days(today,day);
  if(n<0)return 'overdue';if(n===0)return 'today';if(n===1)return 'tomorrow';
  return n<7?noon(day).toLocaleDateString('en',{weekday:'short'}):'in '+n+' days';
}
function ago(at,now){
  var min=Math.floor((now-at)/6e4);
  if(min<1)return 'now';if(min<60)return min+' min';
  var n=days(dayOf(at),dayOf(now));
  return n===0||min<360?Math.floor(min/60)+' h':n===1?'yesterday':n+' days ago';
}
/** How old the board on the screen is, when the daemon does not answer. */
function boardAge(at,now){var a=ago(at,now);return 'This is the board of '+(a==='now'?'a moment ago':/ago$|^yesterday$/.test(a)?a:a+' ago')+'.';}
function dayAgo(at,now){var n=days(dayOf(at),dayOf(now));return n<=0?'today':n===1?'yesterday':n+' days ago';}
function goalLeft(g){
  if(g.daysLeft<0)return g.daysLeft===-1?'from yesterday':'from '+-g.daysLeft+' days ago';
  return g.daysLeft===0?'ends today':g.daysLeft+(g.daysLeft===1?' day left':' days left');
}

/** Where a card may be moved, as the door will answer. */
function movesOf(c){
  if(c.setup&&!c.setup.steps.some(function(s){return s.state==='failed';}))return [];
  return MOVES[c.column].filter(function(to){return !(c.column==='waiting'&&to==='progress'&&c.waiting&&(c.waiting.kind==='question'||c.waiting.kind==='dialog'))&&!(c.column==='backlog'&&to==='planning'&&c.parent);});
}

/** The first ticket both cards name. */
function sameTicket(a,b){var t=(a.tickets||[]).filter(function(x){return (b.tickets||[]).some(function(y){return y.url===x.url;});})[0];return t&&t.key;}
/** What a card can be merged with: open cards of its project on its level, those with the same ticket first. */
function mergeable(m,c,q){
  return m.board.tasks.filter(function(x){return x.project===c.project&&x.id!==c.id&&(x.parent||'')===(c.parent||'')&&x.stage!=='done'&&x.stage!=='dropped'&&(!q.trim()||matches(x,q));})
    .sort(function(a,b){return !!sameTicket(c,b)-!!sameTicket(c,a)||b.updatedAt-a.updatedAt;});
}
/** Which of two cards stays unless the operator swaps them: the one that was started, else the older one. */
function staysFirst(a,b){var x=a.column!=='backlog',y=b.column!=='backlog';return x!==y?x:a.createdAt<b.createdAt;}
/** What the card that stays gets, in words. */
function mergeGets(m,from,to){
  var out=['the text of '+from.id+' under its own'],has=(to.tickets||[]).map(function(t){return t.url;}),fresh=(from.tickets||[]).filter(function(t){return has.indexOf(t.url)<0;}).map(function(t){return t.key;});
  if(fresh.length)out.push((fresh.length>1?'the tickets ':'the ticket ')+fresh.join(' '));
  if((from.links||[]).length||(from.files||[]).length||(from.related||[]).length||from.pr)out.push('its links and files');
  if(from.doneWhen)out.push('its "done when" line');
  if(from.goal&&!to.goal)out.push('its goal');
  if(from.due&&(!to.due||from.due<to.due))out.push('its due date');
  return out;
}

var NOTE={'question.asked':'ask','question.passed-up':'ask','plan.ready':'plan','report.finished':'done','task.done':'done','goal.reached':'done','goal.all-done':'ask','goal.phase-ready':'ask','task.parked':'ask',
  'setup.failed':'error','session.failed':'error','workflow.failed':'error','session.close-failed':'error','chat.failed':'error','report.gave-up':'error','message.not-delivered':'error'};
/** The event as one sentence that says who: "crew invoice-pdf finished: ...". */
function sentence(e,c){
  var t=e.text,m=/^(Asks|Finished|Gave up|Plan ready): ([^]*)$/.exec(t),h=c&&c.holder?c.holder.role+' '+c.holder.name:'';
  if(m&&h)return m[1]==='Plan ready'?h+': plan ready. '+m[2]:h+' '+m[1].toLowerCase()+': '+m[2];
  if(e.kind==='task.done')return 'Marked done';
  return t.charAt(0).toUpperCase()+t.slice(1);
}
/** Every notification, newest first: the log, and what only the light knows (an open dialog, a lost session). */
function notes(m){
  var out=m.events.filter(function(e){return e.kind.indexOf('chat.')!==0&&e.kind!=='message.delivered'&&e.kind!=='session.closed'&&!(e.kind==='goal.edited'&&/^Task /.test(e.text));}).map(function(e){
    var c=e.task&&m.by[e.project+'/'+e.task],k=NOTE[e.kind]||'info';
    // A question for its captain is not one for the operator.
    if(e.kind==='question.asked'&&c&&c.parent)k='info';
    return {kind:k,text:sentence(e,c),at:e.at,seq:e.seq,project:e.project,card:c&&keyOf(c),goal:e.goal,by:e.by,mine:e.by.role==='operator'};
  });
  m.board.tasks.forEach(function(c){
    if(c.waiting&&(c.waiting.kind==='dialog'||c.waiting.kind==='lost'))out.push({kind:c.waiting.kind==='dialog'?'ask':'error',text:(c.holder?c.holder.role+' '+c.holder.name:'A session')+(c.waiting.kind==='dialog'?' has a dialog open: ':' stopped: ')+c.waiting.text,at:c.waiting.since,project:c.project,card:keyOf(c),by:{role:'daemon'}});
  });
  return out.sort(function(a,b){return b.at-a.at||(b.seq||0)-(a.seq||0);});
}
/** seen: {base, log, cards}. What the operator did, and steps on the way, are no news. */
function isNews(n,seen){return !n.mine&&n.at>Math.max(seen.base,seen.log||0,(n.card&&seen.cards[n.card])||0);}
function changedCards(m,seen){
  var out={};
  notes(m).forEach(function(n){if(n.card&&!n.mine&&n.at>Math.max(seen.base,seen.cards[n.card]||0)&&!(n.by.role==='daemon'&&n.kind==='info'))out[n.card]=1;});
  return out;
}
function chatOf(m,project){return m.events.filter(function(e){return e.project===project&&e.kind.indexOf('chat.')===0;}).sort(function(a,b){return a.at-b.at;}).slice(-60);}
/** A title from the first line of what was typed; the text keeps all of it. */
function titleOf(text){
  var l=text.trim().split('\n')[0].trim();if(l.length<=70)return l;
  var cut=l.slice(0,69),sp=cut.lastIndexOf(' ');return (sp>40?cut.slice(0,sp):cut)+'…';
}
`;
