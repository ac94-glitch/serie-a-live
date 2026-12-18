import test from "node:test";
import assert from "node:assert/strict";
import {scopeLeagues, calendarDue, matchAlerts, matchSnapshot, nextCheck, wants} from "../matches.js";

const time = Date.parse("2026-10-31T19:45:00Z");
const before = time - 900000;
const pre = {id:"42",league:"ita.1",home:"Milan",homeId:"1",away:"Inter",awayId:"2",
  kickoff:time,timed:true,state:"pre",goals:[],cards:[],scoreHome:0,scoreAway:0};
const live = {...pre,state:"live"};
const old = {leagues:["ita.1"],teams:[],events:{goal:true,final:true}};
const scope = {...old,events:{...old.events,reminder:true}};
const goal = {...live,scoreHome:1,goals:[{side:"home",player:"A. Rabiot",clock:"10'"}]};

test("Preferenze precedenti, filtro squadre e silenzioso per gara",()=>{
  assert(wants(old,pre,"correction"));
  for(const type of ["kickoff","half","red","reminder"]) assert(!wants(old,pre,type));
  assert(!wants({...old,events:{goal:false,final:true}},pre,"correction"));
  const team = {teams:[{league:"ita.1",id:"2"}],leagues:[],muted:["42"]};
  assert(!wants(team,pre,"goal"));
  assert(!wants(team,{...pre,id:undefined,matchId:"42"},"final"));
  assert(wants(team,{...pre,id:"43"},"final"));
  assert(!wants(team,{...pre,id:"43",league:"uefa.champions"},"goal"));
});
test("Promemoria solo per orari certi e ritorno al calcio d’inizio",()=>{
  assert.equal(calendarDue(pre,[old],before-1),time);
  assert.equal(calendarDue(pre,[scope],before-1),before);
  assert.equal(calendarDue({...pre,timed:false},[scope],before-1),time);
  assert.equal(calendarDue(pre,[scope],time-1000),time);
  assert.equal(matchAlerts(pre,pre,before)[0].body,"Calcio d’inizio alle 20:45");
  assert.equal(nextCheck(pre,pre,before),time);
  assert.equal(nextCheck(pre,null,before),time);
  assert.deepEqual(matchAlerts(pre,{...pre,state:"stopped"},before),[]);
});
test("Calcio d’inizio, gol, rettifica, intervallo e finale",()=>{
  assert.equal(matchAlerts(pre,live,time)[0].type,"kickoff");
  assert.deepEqual(matchAlerts(live,live,time),[]);
  assert.equal(matchAlerts(live,goal)[0].title,"Milan [1] - 0 Inter");
  assert.equal(matchAlerts(live,goal)[0].body,"10’ - A. Rabiot");
  assert.equal(matchAlerts(goal,live)[0].type,"correction");
  assert.equal(matchAlerts(goal,{...goal,half:true})[0].type,"half");
  assert.equal(matchAlerts(goal,{...goal,state:"done"})[0].body,"Risultato Finale");
});
test("Espulsione ESPN senza duplicati al controllo successivo",()=>{
  const snap = matchSnapshot({date:new Date(time).toISOString(),status:{type:{state:"in",name:"STATUS_HALFTIME"}}},
    {id:"42",competitors:["home","away"].map((homeAway,i)=>({homeAway,id:String(i+1),score:0})),
    details:[{team:{id:"2"},redCard:true,clock:{displayValue:"45'+1'"},athletesInvolved:[{id:"8",shortName:"A. Rossi"}]}]});
  assert.equal(matchAlerts(live,snap)[0].body,"Espulsione · 45+1’ - A. Rossi");
  assert.deepEqual(matchAlerts(snap,snap),[]);
});

test("Campanella singola senza seguire la competizione",()=>{
  const fixture = {id:"42",league:"ita.1",until:Date.now()+86400000};
  const only = {leagues:[],teams:[],fixtures:[fixture]};
  assert.deepEqual(scopeLeagues(only),["ita.1"]);
  assert(wants(only,pre,"goal"));
  assert(wants(only,{matchId:"42",league:"ita.1"},"final"));
  assert(!wants(only,{...pre,id:"43"},"goal"));
  assert(!wants(only,{...pre,league:"eng.1"},"goal"));
  assert(!wants({...only,muted:["42"]},pre,"goal"));
  assert.deepEqual(scopeLeagues(only,fixture.until),[]);
});

test("Risultato ai rigori distinto dal punteggio di gara",()=>{
  const final=matchSnapshot({date:new Date(time).toISOString(),status:{type:{name:"STATUS_FINAL_PEN",state:"post"}}},
    {id:"42",competitors:["home","away"].map((homeAway,i)=>({
      homeAway,id:String(i+1),score:"1",shootoutScore:4-i,team:{displayName:i?"Empoli":"Pisa"}
    }))},"ita.coppa_italia");
  assert.equal(final.scoreHome,1);
  assert.equal(matchAlerts({...final,state:"live"},final,time).find(n=>n.type==="final").body,"Finale · Rigori 4–3");
});
