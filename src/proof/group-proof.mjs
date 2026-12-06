import { messages, profiles, screens } from "../contract/lightbox.mjs";
import { renderScreen } from "../runtime/screen.mjs";
import { makeScene, measureScreen, widths } from "./scenes.mjs";

const pluralCounts = { ar: [0, 1, 2, 3, 11, 100], fr: [0, 1, 2, 1_000_000] };

// Render every card where the group's messages really appear. Shared messages
// are measured on each of their cards; messages that only live on other cards
// are never part of the group and never block its approval.
export async function measureGroup(host, locale, items, settings) {
  const viewport = Object.hasOwn(widths, settings.viewport) ? settings.viewport : "standard";
  const profile = Object.hasOwn(profiles, settings.profile) ? settings.profile : "regular";
  // Only contract-valid wording enters the catalog; invalid items fall back to
  // the English source during measurement and stay blocked by their contract.
  const wanted = new Map();
  for (const item of items) {
    if (!item.contractBlocked && item.forms) wanted.set(item.key, item.forms);
  }
  const groupKeys = new Set(items.map(item => item.key));
  const catalog = { locale, entries: Object.fromEntries(wanted) };
  const readings = [];
  const seen = new Set();
  const pages = [...new Set(items.flatMap(item => item.screens))];
  for (const page of pages) {
    const needsCount = screens[page].slots.some(slot => groupKeys.has(slot.key) && messages[slot.key].plural);
    const counts = needsCount ? pluralCounts[locale] : [0];
    for (const count of counts) {
      const scene = { ...makeScene({ screen: page, viewport, profile, count }), confirmed: true };
      const panel = renderScreen(host, catalog, scene, () => {});
      await host.ownerDocument.fonts.ready;
      await new Promise(host.ownerDocument.defaultView.requestAnimationFrame);
      for (const cell of measureScreen(panel)) {
        if (!groupKeys.has(cell.key)) continue;
        const identity = [page, cell.slot, cell.branch, profile, count, viewport].join("/");
        if (seen.has(identity)) continue;
        seen.add(identity);
        readings.push({ ...cell, screen: page, profile, count, viewport });
      }
    }
  }
  host.replaceChildren();
  return readings;
}
