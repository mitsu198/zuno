/* ZUNO global motion system — lightweight, accessible and dependency-free */
(() => {
  const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const pageSelectors = [
    "#authView", "#chatView", "#welcome", "#friendsView", "#messageList",
    "#voiceOverlay", "#callOverlay", "#modal", "#profileBackdrop"
  ].join(",");

  function animateShown(el) {
    if (!(el instanceof HTMLElement) || el.classList.contains("hidden")) {
      if (el instanceof HTMLElement) delete el.dataset.zunoAnimated;
      return;
    }
    if (reduceMotion() || el.dataset.zunoAnimated === "1") return;
    if (el.matches(".message,.auth-card,.modal,.voice-panel,.call-panel")) return;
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

  /* Animate overlays out before display:none is applied. */
  const closable = "#modal,#voiceOverlay,#callOverlay,#profileBackdrop,#mobileSidebarBackdrop";
  function animateHidden(el) {
    if (!(el instanceof HTMLElement) || !el.matches(closable) || el.dataset.zunoExiting === "1") return;
    if (reduceMotion()) return;
    el.dataset.zunoExiting = "1";
    el.classList.remove("hidden");
    el.classList.remove("zuno-enter");
    el.classList.add("zuno-exit");
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      el.classList.add("hidden");
      el.classList.remove("zuno-exit");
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
        if (el.classList.contains("hidden")) animateHidden(el);
        else {
          el.classList.remove("zuno-exit");
          if (el.matches(pageSelectors)) animateShown(el);
        }
      }
      if (record.type === "childList") record.addedNodes.forEach(animateAdded);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });

  document.addEventListener("click", event => {
    if (reduceMotion()) return;
    const button = event.target.closest("button");
    if (!button || button.disabled || button.classList.contains("modal-close")) return;
    button.classList.remove("zuno-tap");
    button.classList.add("zuno-tap");
    button.addEventListener("animationend", () => button.classList.remove("zuno-tap"), { once: true });
  }, { passive: true });

  document.querySelectorAll(pageSelectors).forEach(animateShown);
})();
