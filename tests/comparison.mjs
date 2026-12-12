import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source = readFileSync(new URL("../comparison.js",import.meta.url),"utf8");
const {history,priorRanks,currentRanks} = runInNewContext(source+"\nMatchComparison");
const ids = ["1","2"];
const target = {id:"42",date:"2026-12-10T18:00Z"};

function game(day,home,away,h,a){
  return {id:String(day),date:"2026-12-"+String(day).padStart(2,"0")+"T18:00Z",
    status:"post",competitors:[
      {homeAway:"home",team:{id:home},score:h},
      {homeAway:"away",team:{id:away},score:a}
    ]};
}

test("Precedenti ordinati, senza duplicati, incontri futuri o altre squadre",()=>{
  const past = game(1,2,1,1,0);
  const meetings = history({seasonseries:[{events:[
    game(10,1,2,1,2),game(11,1,2,1,1),game(2,1,3,3,1),past,past,game(4,1,2,"0","0")
  ]}]},target,ids).meetings;
  assert.equal(meetings.length,2);
  assert.equal(meetings[0].h,0);
  assert.equal(meetings[1].home,"2");
});

test("Forma dal punto di vista della squadra, con limite di cinque gare",()=>{
  const events = [1,2,3,4,5,6,11].map(day=>({
    id:day,gameDate:game(day).date,homeTeamId:3,awayTeamId:2,
    homeTeamScore:2,awayTeamScore:day===6 ? 3 : 1
  }));
  const {form} = history({lastFiveGames:[{team:{id:2},events}]},target,ids);
  assert.equal(form[0].length,0);
  assert.equal(form[1].length,5);
  assert.equal(form[1][0].outcome,"V");
  assert.equal(form[1][1].outcome,"P");
});

test("Classifica precedente senza la gara, le simultanee e i risultati successivi",()=>{
  const games = [game(1,2,1,1,0),game(2,1,3,1,1),game(10,1,2,8,0),game(11,1,2,9,0)];
  assert.deepEqual([...priorRanks(games,target,ids,false)],[3,1]);
  assert.equal(priorRanks(games,target,ids,true),null);
  assert.equal(priorRanks([],target,ids,false),null);
  assert.equal(currentRanks({},ids),null);
  const entries = ids.map((id,i)=>({id,stats:[{name:"rank",value:5+i}]}));
  assert.deepEqual([...currentRanks({standings:{groups:[{standings:{entries}}]}},ids)],[5,6]);
});

test("xG mancanti, parziali, contrari o pari a zero",()=>{
  const app = readFileSync(new URL("../app.js",import.meta.url),"utf8");
  const stats = runInNewContext(app.slice(app.indexOf("  function normalizeStatKey("),app.indexOf("  async function summaryFor("))+"\nstatsFromSummary");
  const row = value=>({name:"expectedGoals",value});
  const read = (home,away)=>stats({boxscore:{teams:[{id:1,statistics:home},{id:2,statistics:away}]}},"1","2").find(r=>r.key==="expectedGoals");
  assert.equal(read([],[]),undefined);
  assert.equal(read([row(1.2)],[]),undefined);
  assert.equal(read([row(1.2)],[{name:"expectedGoalsAgainst",value:1}]),undefined);
  assert.equal(read([row(1.2)],[row(0)]).awayDisplay,"0");
});
