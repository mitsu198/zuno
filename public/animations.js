/* ZUNO global interaction motion — no dependencies */
(() => {
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) return;

  const pageSelectors = [
    "#authView", "#chatView", "#welcome", "#friendsView",
    "#messageList", "#voiceOverlay", "#callOverlay", "#modal"
  ].join(",");

  function animateShown(el) {
    if (!(el instanceof HTMLElement)) return;
    if (el.classList.contains("hidden")) {
      delete el.dataset.zunoAnimated;
      return;
    }
    if (el.dataset.zunoAnimated === "1") return;
    if (el.matches(".message,.auth-card,.modal,.voice-panel,.call-panel")) return;
    el.dataset.zunoAnimated = "1";
    el.classList.add("zuno-enter");
    el.addEventListener("animationend", () => el.classList.remove("zuno-enter"), { once: true });
  }

  function animateAdded(el) {
    if (!(el instanceof HTMLElement)) return;
    const selectors = ".friend-row,.channel-item,.community-icon,.voice-room-item,.search-result,.member";
    if (el.matches(selectors)) {
      el.classList.add("zuno-item-enter");
      el.addEventListener("animationend", () => el.classList.remove("zuno-item-enter"), { once: true });
    }
    el.querySelectorAll?.(selectors).forEach(item => {
      item.classList.add("zuno-item-enter");
      item.addEventListener("animationend", () => item.classList.remove("zuno-item-enter"), { once: true });
    });
  }

  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes" && record.attributeName === "class") {
        const el = record.target;
        if (el.matches?.(pageSelectors) && !el.classList.contains("hidden")) animateShown(el);
      }
      if (record.type === "childList") record.addedNodes.forEach(animateAdded);
    }
  });

  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });

  document.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.disabled || button.classList.contains("modal-close")) return;
    button.classList.remove("zuno-tap");
    void button.offsetWidth;
    button.classList.add("zuno-tap");
    window.setTimeout(() => button.classList.remove("zuno-tap"), 180);
  }, { passive: true });

  document.querySelectorAll(pageSelectors).forEach(el => {
    if (!el.classList.contains("hidden")) animateShown(el);
  });
})();
