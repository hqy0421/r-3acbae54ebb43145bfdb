import { inspectMessage } from "../contract/index.mjs";
import { screens, targets } from "../contract/lightbox.mjs";

export function screenKeys(screen) {
  if (!Object.hasOwn(screens, screen)) throw new RangeError("Unknown screen: " + screen);
  return [...new Set(screens[screen].slots.map(slot => slot.key))];
}

export function keyScreens(key) {
  return Object.entries(screens)
    .filter(([, page]) => page.slots.some(slot => slot.key === key))
    .map(([id]) => id);
}

// Resolve the wording that group approval would publish for every key on the card.
// The message open in the editor may carry unsaved changes, so its editor text wins.
export function groupItems(state, locale, screen, editor) {
  if (!targets.includes(locale)) throw new RangeError("Unknown locale: " + locale);
  const editorForms = editor && Object.hasOwn(editor, "key") ? editor.forms : null;
  return screenKeys(screen).map(key => {
    const row = state.rows[locale][key];
    let forms;
    let source;
    const sameAsApproved = row.draft && row.approved &&
      Object.keys(row.approved.forms).every(branch => row.draft[branch] === row.approved.forms[branch]);
    if (editorForms && editor.key === key) {
      forms = editor.forms;
      source = "editor";
    } else if (row.draft && !sameAsApproved) {
      forms = row.draft;
      source = "draft";
    } else if (row.approved) {
      forms = row.approved.forms;
      source = "approved";
    } else if (row.draft) {
      forms = row.draft;
      source = "draft";
    } else {
      forms = null;
      source = "missing";
    }
    const issues = forms ? inspectMessage(key, locale, forms)
      : [{ branch: null, detail: "Enter a non-empty translation." }];
    return {
      key,
      screens: keyScreens(key),
      forms,
      source,
      issues,
      contractBlocked: issues.length > 0,
      overflow: [],
    };
  });
}

// Attach real browser measurements. Each reading identifies the key so a shared
// title is evaluated on every card where it actually appears.
export function attachOverflow(items, readings) {
  const byKey = new Map(items.map(item => [item.key, item]));
  for (const reading of readings) {
    if (reading.over <= 0) continue;
    const item = byKey.get(reading.key);
    if (!item) continue;
    item.overflow.push({
      screen: reading.screen,
      slot: reading.slot,
      branch: reading.branch,
      profile: reading.profile,
      count: reading.count,
      viewport: reading.viewport,
      over: reading.over,
      content: reading.content,
      inline: reading.inline,
    });
  }
  for (const item of items) item.overflowBlocked = item.overflow.length > 0;
  return items;
}

export function groupBlockers(items) {
  return items.filter(item => item.contractBlocked || item.overflow.length > 0);
}

export function groupApprovalPayload(items) {
  return items
    .filter(item => !item.contractBlocked && !item.overflow.length)
    .map(item => ({ key: item.key, forms: item.forms }));
}
