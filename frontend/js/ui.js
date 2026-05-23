document.addEventListener("DOMContentLoaded", () => {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const targets = document.querySelectorAll(
    ".reveal, .auth-story, .auth-panel, .form-box, .categories, .filter-bar, .alert-box, table, .analytics-cards, .waste-dashboard, .email-panel, .shopping-suggestions, .donations-layout, .donations-right, .donations-header, .section-title, .hero, .feature, footer, .latest-transaction, .member"
  );

  targets.forEach((el, index) => {
    el.classList.add("reveal");
    setTimeout(() => {
      el.classList.add("is-visible");
    }, 70 * index);
  });
});
