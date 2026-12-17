// Shared by the application and notification settings.
const appMotion = (() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const exits = new WeakMap();
  const slides = new WeakMap();

  function enter(element,direction){
    if(!element?.animate) return;
    slides.get(element)?.cancel();
    if(reduced.matches) return;
    const animation = element.animate([
      {transform:`translateX(${Math.sign(direction)*26}%)`,opacity:.35},
      {transform:"translateX(0)",opacity:1}
    ],{duration:380,easing:"cubic-bezier(.25,.68,.32,1)"});
    slides.set(element,animation);
  }

  function dismiss(element,finish){
    if(exits.has(element)) return exits.get(element);
    if(!element.animate || reduced.matches){
      finish();
      return Promise.resolve();
    }
    const animation = element.animate([
      {transform:"translateY(80%)",opacity:0}
    ],{duration:270,easing:"cubic-bezier(.4,0,.8,.55)",fill:"forwards"});
    const complete = ()=>{
      exits.delete(element);
      animation.cancel();
      finish();
    };
    const pending = animation.finished.then(complete,complete);
    exits.set(element,pending);
    return pending;
  }

  return {enter,dismiss};
})();
