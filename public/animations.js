/* ZUNO global motion system — lightweight, accessible and dependency-free */
(() => {
  const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const pageSelectors = "#authView,#chatView,#welcome,#friendsView,#messageList,#voiceOverlay,#callOverlay,#modal,#profileBackdrop";
  const closable = "#modal,#voiceOverlay,#callOverlay,#profileBackdrop,#mobileSidebarBackdrop";

  function animateShown(el) {
    if (!(el instanceof HTMLElement) || el.classList.contains("hidden") || reduceMotion()) return;
    if (el.dataset.zunoAnimated === "1" || el.matches(".message,.auth-card,.modal,.voice-panel,.call-panel")) return;
    el.dataset.zunoAnimated = "1";
    el.classList.remove("zuno-exit");
    el.classList.add("zuno-enter");
    el.addEventListener("animationend", () => {
      el.classList.remove("zuno-enter");
      delete el.dataset.zunoAnimated;
    }, { once: true });
  }

  function animateAdded(el) {
    if (!(el instanceof HTMLElement) || reduceMotion()) return;
    const selectors = ".friend-row,.channel-item,.community-icon,.voice-room-item,.search-result,.member,.voice-participant";
    const add = node => {
      if (!node.matches?.(selectors)) return;
      node.classList.add("zuno-item-enter");
      node.addEventListener("animationend", () => node.classList.remove("zuno-item-enter"), { once: true });
    };
    add(el);
    el.querySelectorAll?.(selectors).forEach(add);
  }

  function animateHidden(el) {
    if (!(el instanceof HTMLElement) || !el.matches(closable) || el.dataset.zunoExiting === "1" || reduceMotion()) return;
    el.dataset.zunoExiting = "1";
    el.classList.remove("hidden", "zuno-enter");
    el.classList.add("zuno-exit");
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      el.className = [...el.classList].filter(name => name !== "zuno-exit").concat("hidden").join(" ");
      el.dataset.zunoClosed = "1";
      delete el.dataset.zunoExiting;
    };
    el.addEventListener("animationend", finish, { once: true });
    window.setTimeout(finish, 380);
  }

  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes" && record.attributeName === "class") {
        const el = record.target;
        if (!(el instanceof HTMLElement)) continue;
        const wasHidden = (record.oldValue || "").split(/\s+/).includes("hidden");
        const isHidden = el.classList.contains("hidden");
        if (!wasHidden && isHidden) {
          if (el.dataset.zunoClosed === "1") delete el.dataset.zunoClosed;
          else animateHidden(el);
        } else if (wasHidden && !isHidden && el.dataset.zunoExiting !== "1") {
          delete el.dataset.zunoClosed;
          animateShown(el);
        }
      }
      if (record.type === "childList") record.addedNodes.forEach(animateAdded);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["class"] });

  document.addEventListener("click", event => {
    if (reduceMotion()) return;
    const button = event.target.closest("button");
    if (!button || button.disabled || button.classList.contains("modal-close")) return;
    button.classList.remove("zuno-tap");
    void button.offsetWidth;
    button.classList.add("zuno-tap");
    button.addEventListener("animationend", () => button.classList.remove("zuno-tap"), { once: true });
  }, { passive: true });

  document.querySelectorAll(pageSelectors).forEach(animateShown);
})();
