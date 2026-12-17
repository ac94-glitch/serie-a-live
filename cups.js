(() => {
  const stages = {
    "ita.coppa_italia":["first-round","second-round","round-of-16"],
    "esp.copa_del_rey":["first-round","second-round","round-of-32","round-of-16"],
    "eng.fa":["third-round","fourth-round","fifth-round"],
    "eng.league_cup":["second-round","third-round","fourth-round"],
    "ger.dfb_pokal":["first-round","second-round","round-of-16"],
    "fra.coupe_de_france":["round-of-64","round-of-32","round-of-16"]
  };
  for(const list of Object.values(stages)) list.push("quarterfinals","semifinals","final");
  const labels = {
    "first-round":"Primo turno","second-round":"Secondo turno","third-round":"Terzo turno",
    "fourth-round":"Quarto turno","fifth-round":"Quinto turno","round-of-64":"Trentaduesimi",
    "round-of-32":"Sedicesimi","round-of-16":"Ottavi",quarterfinals:"Quarti",semifinals:"Semifinali",final:"Finale"
  };
  function stage(ev){
    return ev?.season?.slug?.replace(/^(quarter|semi)-finals$/,"$1finals");
  }
  globalThis.CalcioCups = {
    stages,labels,stage,
    includes:(id,ev)=>!stages[id] || stages[id].includes(stage(ev)),
    doubleLeg:(id,round)=>round==="semifinals" && ["ita.coppa_italia","esp.copa_del_rey","eng.league_cup"].includes(id)
  };
})();
