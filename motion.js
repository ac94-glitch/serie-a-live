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
      {transform:`translateX(${Math.sign(direction)*22}px)`,opacity:.68},
      {transform:"translateX(0)",opacity:1}
    ],{duration:240,easing:"cubic-bezier(.22,.82,.28,1)"});
    slides.set(element,animation);
  }

  function dismiss(element,finish){
    if(exits.has(element)) return exits.get(element);
    if(!element.animate || reduced.matches){
      finish();
      return Promise.resolve();
    }
    const animation = element.animate([
      {transform:"translateY(36px)",opacity:0}
    ],{duration:170,easing:"ease-in",fill:"forwards"});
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
