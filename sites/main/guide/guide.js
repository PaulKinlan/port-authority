// Lazily mount interactive pattern demos when a reader expands a <details class="live"> disclosure.
import { mount } from "/patterns/demos.js";
import { all } from "/patterns/all.js";
import { built } from "/patterns/built.js";
import { bites } from "/patterns/bites.js";

const find = (id) =>
  all.find((d) => d.id === id) ||
  built.find((d) => d.id === id) ||
  bites.find((d) => d.id === id);

for (const card of document.querySelectorAll('details.live[id^="live-"]')) {
  const demo = find(card.id.slice(5));
  if (!demo) continue;
  const el = card.querySelector(".demo");
  const boot = () => {
    if (!card.open || card.dataset.mounted || !el) return;
    card.dataset.mounted = "1";
    mount(el, demo, undefined, { autoplay: false });
  };
  card.addEventListener("toggle", boot);
  if (card.open) boot();
}
