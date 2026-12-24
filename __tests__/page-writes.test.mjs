import { describe, it, expect } from "vitest";
import {
  projectFieldsFrom, completedAtFor, newProjectRow, insertProjectStatement, updateProjectStatement, completedPayload,
  budgetFieldsFrom, insertBudgetItemStatement, updateBudgetItemStatement, budgetCrossing,
  assigneeFrom, mayAssign, insertChecklistItemStatement, updateChecklistItemStatement, insertCompletionStatement,
  fullyLoadedFrom, childPageRead, completionReads, fmtDate, cardMeta, tabLabel, checklistMeta,
} from "../src/page-logic.js";

const flat = (sql) => sql.replace(/\s+/g, " ").trim();

/** The columns an INSERT names, each with the parameter it gets. */
function inserted({ sql, params }) {
  const [, table, cols, values] = /^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)$/.exec(flat(sql));
  const names = cols.split(",").map((c) => c.trim());
  expect(values.split(",").map((v) => v.trim())).toEqual(names.map(() => "?"));
  expect(params).toHaveLength(names.length);
  return { table, row: Object.fromEntries(names.map((c, i) => [c, params[i]])) };
}

const NOW = "2026-05-01T12:00:00.000Z";

describe("the project form", () => {
  const form = (over = {}) => ({ name: "Bathroom", description: "", status: "planning", target: "", budget: "", visibility: "adults", ...over });
  it("is trimmed, with a budget in cents and nothing where nothing was given", () => {
    expect(projectFieldsFrom(form({ name: "  Bathroom ", description: " New tile ", status: "active", target: "2026-09-01", budget: " 12000.50 ", visibility: "everyone" }))).toEqual({
      fields: { name: "Bathroom", description: "New tile", status: "active", target_date: "2026-09-01", budget_cap_cents: 1200050, visibility: "everyone" },
    });
    expect(projectFieldsFrom(form()).fields).toEqual({ name: "Bathroom", description: "", status: "planning", target_date: null, budget_cap_cents: null, visibility: "adults" });
    expect(projectFieldsFrom(form({ budget: "0" })).fields.budget_cap_cents).toBe(0);
  });
  it("goes back to the input that cannot be saved", () => {
    expect(projectFieldsFrom(form({ name: "   " }))).toEqual({ focus: "f-name" });
    expect(projectFieldsFrom(form({ budget: "lots" }))).toEqual({ focus: "f-budget" });
    expect(projectFieldsFrom(form({ budget: "-5" }))).toEqual({ focus: "f-budget" });
  });
});

describe("saving a project", () => {
  const fields = { name: "Bathroom", description: "Tile", status: "active", target_date: "2026-09-01", budget_cap_cents: 1200000, visibility: "everyone" };
  it("a new one is stored as its creator's, open, with no photos", () => {
    const row = newProjectRow(fields, { id: "p1", createdBy: "m1", now: NOW });
    expect(inserted(insertProjectStatement(row))).toEqual({
      table: "app_projects__projects",
      row: { id: "p1", ...fields, file_ids: "[]", photo_thumbs: "{}", created_by: "m1", created_at: NOW, updated_at: NOW, completed_at: null },
    });
    // The page holds the same row, with the one column the insert leaves to its default.
    expect(row).toEqual({ id: "p1", ...fields, file_ids: "[]", photo_thumbs: "{}", created_by: "m1", created_at: NOW, updated_at: NOW, completed_at: null, source_event_id: null });
  });
  it("one entered as already done is finished now", () => {
    expect(newProjectRow({ ...fields, status: "done" }, { id: "p1", createdBy: "m1", now: NOW }).completed_at).toBe(NOW);
  });
  it("keeps the day it was first finished, and forgets it when it is reopened", () => {
    const done = { completed_at: "2026-04-01T00:00:00.000Z" };
    expect(completedAtFor(done, "done", NOW)).toBe("2026-04-01T00:00:00.000Z");
    expect(completedAtFor({ completed_at: null }, "done", NOW)).toBe(NOW);
    expect(completedAtFor(done, "active", NOW)).toBeNull();
  });
  it("only the owner's edit names who can see it: anyone else's would change no row at all", () => {
    expect(updateProjectStatement("p1", fields, { owns: true, completedAt: null, now: NOW })).toEqual({
      sql: "UPDATE app_projects__projects SET name = ?, description = ?, status = ?, visibility = ?, target_date = ?, budget_cap_cents = ?, completed_at = ?, updated_at = ? WHERE id = ?",
      params: ["Bathroom", "Tile", "active", "everyone", "2026-09-01", 1200000, null, NOW, "p1"],
    });
    expect(updateProjectStatement("p1", fields, { owns: false, completedAt: "2026-04-01", now: NOW })).toEqual({
      sql: "UPDATE app_projects__projects SET name = ?, description = ?, status = ?, target_date = ?, budget_cap_cents = ?, completed_at = ?, updated_at = ? WHERE id = ?",
      params: ["Bathroom", "Tile", "active", "2026-09-01", 1200000, "2026-04-01", NOW, "p1"],
    });
  });
  it("a finished project is announced with its exact spend, or with none when that is not known", () => {
    const project = { id: "p1", name: "Bathroom", description: "private detail" };
    expect(completedPayload(project, { committedCents: 1150000 })).toEqual({ project_id: "p1", name: "Bathroom", committed_cents: 1150000 });
    expect(completedPayload(project, { committedCents: 0 })).toEqual({ project_id: "p1", name: "Bathroom", committed_cents: 0 });
    expect(completedPayload(project, null)).toEqual({ project_id: "p1", name: "Bathroom" });
  });
});

describe("the line item form", () => {
  const form = (over = {}) => ({ label: "Tile", vendor: "", estimate: "0.00", actual: "", purchased: false, ...over });
  it("a price not typed is not known yet, and a price of zero is free", () => {
    expect(budgetFieldsFrom(form({ label: " Tile ", vendor: " Depot ", estimate: "2400.10", purchased: true }))).toEqual({
      fields: { label: "Tile", vendor_name: "Depot", estimated_cents: 240010, actual_cents: null, purchased: 1 },
    });
    expect(budgetFieldsFrom(form({ estimate: "", actual: " 0 " })).fields).toEqual({ label: "Tile", vendor_name: "", estimated_cents: 0, actual_cents: 0, purchased: 0 });
    expect(budgetFieldsFrom(form({ actual: "2680.99" })).fields.actual_cents).toBe(268099);
  });
  it("goes back to the input that cannot be saved", () => {
    expect(budgetFieldsFrom(form({ label: " " }))).toEqual({ focus: "f-label" });
    for (const bad of ["-1", "x"]) {
      expect(budgetFieldsFrom(form({ estimate: bad }))).toEqual({ focus: "f-estimate" });
      expect(budgetFieldsFrom(form({ actual: bad }))).toEqual({ focus: "f-actual" });
    }
  });
});

describe("saving a line item", () => {
  it("every value goes under its own column", () => {
    const item = {
      id: "b1", project_id: "p1", label: "Tile", vendor_name: "Depot", estimated_cents: 240000, actual_cents: 268000, purchased: 1, sort_order: 4,
      created_by: "m1", created_at: NOW, updated_at: "2026-05-01T12:00:01.000Z",
    };
    expect(inserted(insertBudgetItemStatement(item))).toEqual({ table: "app_projects__budget_items", row: item });
    const update = updateBudgetItemStatement("b1", item, NOW);
    expect(flat(update.sql)).toBe("UPDATE app_projects__budget_items SET label = ?, vendor_name = ?, estimated_cents = ?, actual_cents = ?, purchased = ?, updated_at = ? WHERE id = ?");
    expect(update.params).toEqual(["Tile", "Depot", 240000, 268000, 1, NOW, "b1"]);
  });

  describe("against the budget", () => {
    // A $10,000 cap.
    const project = { budget_cap_cents: 1000000 };
    const worth = (estimated_cents, actual_cents = null) => ({ estimated_cents, actual_cents });
    it("a new line adds what it is worth, and going over is said once", () => {
      expect(budgetCrossing(project, 600000, null, worth(400000))).toEqual({ afterCents: 1000000, crossed: false });
      expect(budgetCrossing(project, 600000, null, worth(400000, 500000))).toEqual({ afterCents: 1100000, crossed: true });
      expect(budgetCrossing(project, 1100000, null, worth(100))).toEqual({ afterCents: 1100100, crossed: false });
    });
    it("an edit counts only the difference, so renaming the line that broke the budget is not a second overrun", () => {
      expect(budgetCrossing(project, 1100000, worth(500000), worth(500000))).toEqual({ afterCents: 1100000, crossed: false });
      expect(budgetCrossing(project, 900000, worth(300000), worth(300000, 450000))).toEqual({ afterCents: 1050000, crossed: true });
      expect(budgetCrossing(project, 1100000, worth(500000), worth(500000, 300000))).toEqual({ afterCents: 900000, crossed: false });
    });
    it("a total that is not known stays unknown and announces nothing", () => {
      expect(budgetCrossing(project, null, null, worth(2000000))).toEqual({ afterCents: null, crossed: false });
    });
    it("a project with no budget is never over it", () => {
      expect(budgetCrossing({ budget_cap_cents: null }, 0, null, worth(500))).toEqual({ afterCents: 500, crossed: false });
    });
  });
});

describe("who a checklist item is for", () => {
  const adult = { id: "a1", role: "adult" }, child = { id: "k1", role: "child" };
  const project = { id: "p1", visibility: "adults", created_by: "a1" };
  it("is what was picked, but a picker that could not load its list changes nothing", () => {
    expect(assigneeFrom({ disabled: false, value: "a1" }, { assignee_id: "k1" })).toBe("a1");
    expect(assigneeFrom({ disabled: false, value: "" }, { assignee_id: "k1" })).toBeNull();
    expect(assigneeFrom({ disabled: true, value: "" }, { assignee_id: "k1" })).toBe("k1");
    expect(assigneeFrom({ disabled: true, value: "" }, null)).toBeNull();
    expect(assigneeFrom({ disabled: true, value: "" }, { assignee_id: null })).toBeNull();
  });
  it("cannot newly be somebody who cannot open the project; somebody already on it stays", () => {
    expect(mayAssign("a1", null, project, [adult, child])).toBe(true);
    expect(mayAssign("k1", null, project, [adult, child])).toBe(false);
    expect(mayAssign("k1", { assignee_id: "a1" }, project, [adult, child])).toBe(false);
    expect(mayAssign("k1", { assignee_id: "k1" }, project, [adult, child])).toBe(true);
    // Somebody who has left the household is not in the list, but keeps the item until it is given away.
    expect(mayAssign("gone", { assignee_id: "gone" }, project, [adult])).toBe(true);
    expect(mayAssign("gone", null, project, [adult])).toBe(false);
    expect(mayAssign(null, { assignee_id: "k1" }, project, [adult])).toBe(true);
    expect(mayAssign(null, null, project, [])).toBe(true);
  });
});

describe("saving a checklist item, and ticking it off", () => {
  it("every value goes under its own column", () => {
    const item = {
      id: "c1", project_id: "p1", title: "Choose grout", due_date: "2026-05-10", assignee_id: "k1", is_milestone: 1, sort_order: 3,
      created_by: "a1", created_at: NOW, updated_at: "2026-05-01T12:00:01.000Z",
    };
    expect(inserted(insertChecklistItemStatement(item))).toEqual({ table: "app_projects__checklist_items", row: item });
    const update = updateChecklistItemStatement("c1", item, NOW);
    expect(flat(update.sql)).toBe("UPDATE app_projects__checklist_items SET title = ?, due_date = ?, assignee_id = ?, is_milestone = ?, updated_at = ? WHERE id = ?");
    expect(update.params).toEqual(["Choose grout", "2026-05-10", "k1", 1, NOW, "c1"]);
    const completion = { id: "x1", project_id: "p1", item_id: "c1", done_by: "k1", done_at: NOW };
    expect(inserted(insertCompletionStatement(completion))).toEqual({ table: "app_projects__checklist_completions", row: completion });
  });
});

describe("what a capped read is known to hold", () => {
  const rows = (...ids) => ids.map((project_id) => ({ project_id }));
  it("under its cap, everything; at its cap, all but the project it was cut in", () => {
    expect(fullyLoadedFrom(rows("a", "b"), 3)).toBeNull();
    expect(fullyLoadedFrom([], 3)).toBeNull();
    expect(fullyLoadedFrom(rows("a", "a", "b", "c", "c"), 5)).toEqual(new Set(["a", "b"]));
    expect(fullyLoadedFrom(rows("a", "a"), 2)).toEqual(new Set());
  });
});

describe("a page of a project's rows", () => {
  it("starts at the top, in the tab's own order", () => {
    expect(childPageRead("p1", "checklist", null, 200)).toEqual({
      sql: "SELECT * FROM app_projects__checklist_items WHERE project_id = ? ORDER BY sort_order, created_at, id LIMIT 200", params: ["p1"],
    });
  });
  it("resumes after the last row held", () => {
    expect(childPageRead("p1", "notes", [NOW, "n9"], 50)).toEqual({
      sql: "SELECT * FROM app_projects__notes WHERE project_id = ? AND (created_at < ? OR (created_at = ? AND (id > ?))) ORDER BY created_at DESC, id LIMIT 50",
      params: ["p1", NOW, NOW, "n9"],
    });
  });
  it("asks for every item's completion, at most 90 values to a statement", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `c${i}`);
    const reads = completionReads("p1", ids);
    expect(reads.map((r) => r.params.length)).toEqual([90, 90, 23]);
    expect(reads.flatMap((r) => r.params.slice(1))).toEqual(ids);
    for (const r of reads) { expect(r.params[0]).toBe("p1"); expect(r.sql.match(/\?/g)).toHaveLength(r.params.length); }
    expect(completionReads("p1", ["c1", "c2"])).toEqual([
      { sql: "SELECT * FROM app_projects__checklist_completions WHERE project_id = ? AND item_id IN (?, ?)", params: ["p1", "c1", "c2"] },
    ]);
  });
});

describe("what a card, a tab and an item say", () => {
  const project = { target_date: "2026-09-01", budget_cap_cents: 1200000, file_ids: '["f1","f2"]' };
  const summary = { lineItems: 4, committedCents: 900000, estimatedCents: 800000, checklistItems: 7, checklistDone: 3, notes: 5 };
  it("a date is the day it names, wherever it is read", () => {
    expect(["2026-09-01", "2026-01-31", "", null, "soon", "2026-09"].map(fmtDate)).toEqual(["Sep 1, 2026", "Jan 31, 2026", "", "", "soon", "2026-09"]);
  });
  it("a card states the goal, the progress and the money, and no number that is not known", () => {
    expect(cardMeta(project, summary)).toEqual(["Aiming for Sep 1, 2026", "3/7 done", "$9,000.00 of $12,000.00"]);
    expect(cardMeta({ ...project, budget_cap_cents: null }, summary)).toEqual(["Aiming for Sep 1, 2026", "3/7 done", "$9,000.00 budgeted"]);
    expect(cardMeta({ ...project, target_date: null }, null)).toEqual([]);
    expect(cardMeta({}, { ...summary, lineItems: 0, committedCents: 0, checklistItems: 0, checklistDone: 0 })).toEqual([]);
    // A budget with nothing spent against it is a real zero.
    expect(cardMeta({ budget_cap_cents: 1200000 }, { ...summary, lineItems: 0, committedCents: 0, checklistItems: 0 })).toEqual(["$0.00 of $12,000.00"]);
  });
  it("a tab's count is the whole project's, or left off", () => {
    const labels = (s) => ["budget", "checklist", "notes", "photos"].map((t) => tabLabel(t, project, s));
    expect(labels(summary)).toEqual(["Budget (4)", "Checklist (3/7)", "Decisions (5)", "Photos (2)"]);
    expect(labels(null)).toEqual(["Budget", "Checklist", "Decisions", "Photos (2)"]);
    expect(tabLabel("checklist", project, { ...summary, checklistItems: 0 })).toBe("Checklist");
  });
  it("an item says when it is due, who it is for, and who closed it", () => {
    const nameOf = (id) => ({ k1: "Casey", a1: "Alex" })[id];
    const item = { due_date: "2026-05-10", assignee_id: "k1" };
    expect(checklistMeta(item, null, nameOf)).toEqual(["Due May 10, 2026", "Casey"]);
    expect(checklistMeta(item, { done_by: "a1" }, nameOf)).toEqual(["Was due May 10, 2026", "Casey", "Done by Alex"]);
    expect(checklistMeta({ due_date: null, assignee_id: null }, null, nameOf)).toEqual([]);
  });
});
