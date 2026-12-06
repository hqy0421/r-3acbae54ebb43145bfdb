import { screens } from "../contract/lightbox.mjs";
import { measureGroup } from "../proof/group-proof.mjs";
import { attachOverflow, groupApprovalPayload, groupItems } from "../review/group-approval.mjs";
import { button, node } from "./widgets.mjs";

const sourceLabels = {
  editor: "Editor text",
  draft: "Saved draft",
  approved: "Approved text",
  missing: "No translation",
};

// Whole-card approval. Every message that appears on the selected card is one
// group: a contract error or real overflow on any item blocks the whole group.
export function mountGroupApproval({ getState, activeKey, locale, screen, settings, editorForms, onApproved, onError }) {
  const panel = node("section", null, { class: "group-approval", "aria-labelledby": "group-title" });
  const canvas = node("div", null, { class: "group-measuring", "aria-hidden": "true" });
  panel.append(node("h3", undefined, { id: "group-title" }), node("p", null, { class: "group-intro" }));
  const list = node("ul", null, { class: "group-list" });
  const action = button("Approve card messages", null, "primary");
  const actionRow = node("div", null, { class: "group-actions" });
  actionRow.append(action);
  const statusLine = node("p", null, { class: "group-status", role: "status" });
  panel.append(list, actionRow, statusLine);

  let items = [];
  let ticket = 0;

  function describe(item) {
    const row = node("li");
    row.dataset.key = item.key;
    const head = node("div", null, { class: "group-item-head" });
    head.append(node("strong", item.key), node("span", sourceLabels[item.source]));
    row.append(head);
    const messages = [];
    for (const issue of item.issues) {
      messages.push(node("span", [issue.branch, issue.detail].filter(Boolean).join(" · "), { class: "group-contract" }));
    }
    for (const over of item.overflow) {
      messages.push(node("span",
        "Overflow on " + screens[over.screen].label + " · " + over.slot + " · " + over.branch +
          " · " + over.profile + " · count " + over.count + " · " + over.content + "/" + over.inline + " px",
        { class: "group-overflow" }));
    }
    if (!messages.length) messages.push(node("span", "Fits and passes the contract.", { class: "group-ok" }));
    const box = node("div", null, { class: "group-item-issues" });
    box.append(...messages);
    row.append(box);
    row.dataset.blocked = String(item.contractBlocked || item.overflow.length > 0);
    return row;
  }

  function draw() {
    panel.querySelector("#group-title").textContent = "Approve this card · " + screens[screen()].label;
    panel.querySelector(".group-intro").textContent =
      "Approve every message shown on this card together. A shared title is also measured on each other card where it appears. Nothing is approved while one item fails.";
    list.replaceChildren(...items.map(describe));
    const blockers = items.filter(item => item.contractBlocked || item.overflow.length > 0).length;
    action.disabled = blockers > 0 || items.length === 0;
    statusLine.dataset.error = String(blockers > 0);
    statusLine.textContent = blockers
      ? blockers + " of " + items.length + " messages block this card's approval."
      : items.length + " messages are ready to approve as one group.";
  }

  async function evaluate() {
    const current = ++ticket;
    const state = getState();
    const nextItems = groupItems(state, locale(), screen(), { key: activeKey(), forms: editorForms() });
    let readings = [];
    try {
      readings = await measureGroup(canvas, locale(), nextItems, settings());
    } catch (error) {
      if (current === ticket) {
        statusLine.dataset.error = "true";
        statusLine.textContent = error.message;
      }
      return;
    }
    if (current !== ticket) return;
    items = nextItems;
    attachOverflow(items, readings);
    draw();
  }

  action.addEventListener("click", async () => {
    action.disabled = true;
    try {
      const payload = groupApprovalPayload(items);
      if (payload.length !== items.length) {
        await evaluate();
        return;
      }
      const response = await fetch("/api/approve-group", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ locale: locale(), items: payload, revision: getState().revision }),
      });
      const data = await response.json();
      if (!response.ok) {
        onError(data.error + (data.issues?.length ? " " + data.issues.map(i => [i.key, i.branch, i.detail].filter(Boolean).join(" · ")).join(" | ") : ""));
        await evaluate();
        return;
      }
      onApproved(data);
      await evaluate();
    } catch (error) {
      onError(error.message);
      action.disabled = false;
    }
  });

  return {
    panel,
    canvas,
    refresh: evaluate,
  };
}
