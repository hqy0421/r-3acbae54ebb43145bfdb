import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { messages } from "../src/contract/lightbox.mjs";
import { openWorkspace, ReviewError } from "../src/review/workspace.mjs";
import { attachOverflow, groupApprovalPayload, groupBlockers, groupItems, keyScreens, screenKeys } from "../src/review/group-approval.mjs";
import { offlineAdapter } from "../src/suggest/offline.mjs";
import { buildCatalog } from "../src/release/catalog.mjs";
import { createWorkbench } from "../src/workbench/server.mjs";

function forms(locale, key) {
  return offlineAdapter.propose({ locale, key, brief: "standard" })[0].forms;
}

test("screen groups contain the card messages and shared titles list every card", () => {
  assert.deepEqual(screenKeys("selection"),
    ["navbar.brand", "selection.title", "selection.ready", "selection.keep", "selection.saved"]);
  assert.deepEqual(keyScreens("navbar.brand"), ["collection", "selection", "share"]);
  assert.deepEqual(keyScreens("selection.keep"), ["selection"]);
});

test("group items prefer editor text, then drafts, then approved wording", () => {
  const workspace = openWorkspace();
  workspace.approve({ locale: "fr", key: "navbar.brand", forms: forms("fr", "navbar.brand"), revision: 0 });
  workspace.save({ locale: "fr", key: "selection.title", forms: forms("fr", "selection.title"), revision: 1 });
  // Touch selection.ready without re-approving it so an approved row keeps an older draft.
  workspace.approve({ locale: "fr", key: "selection.ready", forms: forms("fr", "selection.ready"), revision: 2 });
  workspace.save({ locale: "fr", key: "selection.ready", forms: { one: "x", other: "y" }, revision: 3 });
  const state = workspace.snapshot();
  const items = groupItems(state, "fr", "selection", null);
  const byKey = Object.fromEntries(items.map(item => [item.key, item]));
  assert.equal(byKey["navbar.brand"].source, "approved");
  assert.equal(byKey["selection.title"].source, "draft");
  assert.equal(byKey["selection.ready"].source, "draft");
  assert.equal(byKey["selection.keep"].source, "missing");
  assert.match(byKey["selection.ready"].issues[0].detail, /Missing placeholder/);
  assert.match(byKey["selection.keep"].issues[0].detail, /non-empty/);

  const editorItems = groupItems(state, "fr", "selection", {
    key: "selection.ready",
    forms: { one: "sans variable", other: "{count} photos de {album}" },
  });
  const edited = editorItems.find(item => item.key === "selection.ready");
  assert.equal(edited.source, "editor");
  assert.ok(edited.contractBlocked);
});

test("overflow on a shared title is attributed to that message and blocks the group", () => {
  const workspace = openWorkspace();
  const state = workspace.snapshot();
  const items = groupItems(state, "fr", "selection", null).map(item => ({
    ...item,
    forms: item.forms ?? forms("fr", item.key),
    issues: [],
    contractBlocked: false,
  }));
  const readings = [
    { key: "navbar.brand", slot: "brand", screen: "share", branch: "text", profile: "long", count: 0, viewport: "compact", over: 12, content: 230, inline: 218 },
    { key: "selection.title", slot: "tray-title", screen: "selection", branch: "text", profile: "long", count: 0, viewport: "compact", over: 0, content: 100, inline: 218 },
  ];
  attachOverflow(items, readings);
  const blocked = groupBlockers(items);
  assert.deepEqual(blocked.map(item => item.key), ["navbar.brand"]);
  assert.equal(blocked[0].overflow[0].screen, "share");
  assert.equal(groupApprovalPayload(items).length, items.length - 1);
});

test("atomic group approval publishes nothing when one item is invalid", () => {
  const workspace = openWorkspace();
  const keys = screenKeys("collection");
  const good = keys.slice(1).map(key => ({ key, forms: forms("fr", key) }));
  const broken = { key: keys[0], forms: { text: "" } };
  assert.throws(() => workspace.approveGroup({ locale: "fr", revision: 0, items: [...good, broken] }), ReviewError);
  const after = workspace.snapshot();
  assert.equal(after.revision, 0);
  for (const { key } of good) assert.equal(after.rows.fr[key].approved, null);
});

test("a clean group approves together in one revision and reaches the exported catalog", () => {
  const workspace = openWorkspace();
  const items = screenKeys("share").map(key => ({ key, forms: forms("fr", key) }));
  const result = workspace.approveGroup({ locale: "fr", revision: 0, items });
  assert.equal(result.revision, 1);
  assert.deepEqual(result.keys.sort(), screenKeys("share").sort());
  for (const { key, forms: wording } of items) {
    assert.deepEqual(result.state.rows.fr[key].approved.forms, wording);
    assert.deepEqual(result.state.rows.fr[key].draft, wording);
  }
  // Messages used only by other cards must not have been touched.
  assert.equal(result.state.rows.fr["selection.keep"].approved, null);

  // Approve every remaining locale key, then confirm the exported catalog
  // carries exactly the group-approved wording for the share card.
  for (const key of Object.keys(messages)) {
    if (screenKeys("share").includes(key)) continue;
    workspace.approve({ locale: "fr", key, revision: workspace.snapshot().revision, forms: forms("fr", key) });
  }
  const catalog = buildCatalog(workspace.snapshot(), "fr");
  for (const { key, forms: wording } of items) assert.deepEqual(catalog.messages[key], wording);
});

test("group approval over HTTP is all-or-nothing and export shows the approved text", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tilelingo-group-"));
  const file = join(directory, "workspace.json");
  const server = createWorkbench({ workspace: openWorkspace(file) });
  await new Promise(ready => server.listen(0, "127.0.0.1", ready));
  t.after(async () => {
    await new Promise(done => server.close(done));
    await rm(directory, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const post = async (route, body) => {
    const response = await fetch(base + "/api/" + route, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };

  const bad = await post("approve-group", {
    locale: "fr", revision: 0,
    items: screenKeys("collection").map(key => ({
      key,
      forms: key === "collection.title" ? { text: "Album" } : forms("fr", key),
    })),
  });
  assert.equal(bad.status, 422);
  assert.equal(bad.data.issues[0].key, "collection.title");
  const stillEmpty = await (await fetch(base + "/api/workspace")).json();
  assert.equal(stillEmpty.revision, 0);
  assert.equal(stillEmpty.rows.fr["collection.open"].approved, null);

  const ok = await post("approve-group", {
    locale: "fr", revision: 0,
    items: screenKeys("collection").map(key => ({ key, forms: forms("fr", key) })),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.state.revision, 1);

  // Finish the remaining locale keys individually, then export.
  let revision = 1;
  for (const key of Object.keys(messages)) {
    if (screenKeys("collection").includes(key)) continue;
    const applied = await post("approve", { locale: "fr", key, revision, forms: forms("fr", key) });
    assert.equal(applied.status, 200, key);
    revision = applied.data.state.revision;
  }
  const catalog = await (await fetch(base + "/api/catalog?locale=fr")).json();
  const download = await catalog;
  assert.deepEqual(download.messages["collection.title"], forms("fr", "collection.title"));
  assert.doesNotThrow(() => buildCatalog(openWorkspace(file).snapshot(), "fr"));
});
