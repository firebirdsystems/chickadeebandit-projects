/**
 * What the page writes, reads and says, worked out from values instead of the
 * DOM: the statements it sends, the fields a form's inputs mean, what an event
 * carries, and the totals a card and a tab state. index.html reads the inputs,
 * calls these, and draws. No DOM, no fetch — importable in both browser and
 * test environments.
 */

import {
  CHILD_ORDERS, D1_MAX_BINDS, assignableMembers, budgetStatusFrom, chunk, committedOf, crossedCap, fmtDollars, keysetClause,
  parseFileIds, progressFrom, toCents,
} from "./logic.js";

// ── Projects ─────────────────────────────────────────────────────────────────

/**
 * The project form's inputs as the columns to save: { fields }, or { focus }
 * with the id of the input to go back to. No budget typed is no cap (null).
 */
export function projectFieldsFrom(form) {
  const name = form.name.trim();
  if (!name) return { focus: "f-name" };
  const budgetRaw = form.budget.trim();
  let capCents = null;
  if (budgetRaw !== "") {
    capCents = toCents(budgetRaw);
    if (!Number.isInteger(capCents) || capCents < 0) return { focus: "f-budget" };
  }
  return {
    fields: {
      name,
      description: form.description.trim(),
      status: form.status,
      target_date: form.target || null,
      budget_cap_cents: capCents,
      visibility: form.visibility,
    },
  };
}

/** When a project was finished, once its status is `status`: the first time it was marked done, or null while it is open. */
export function completedAtFor(project, status, now) {
  return status === "done" ? (project.completed_at ?? now) : null;
}

export function newProjectRow(fields, { id, createdBy, now }) {
  return {
    id, ...fields, file_ids: "[]", photo_thumbs: "{}",
    created_by: createdBy, created_at: now, updated_at: now,
    completed_at: fields.status === "done" ? now : null, source_event_id: null,
  };
}

export function insertProjectStatement(project) {
  return {
    sql: `INSERT INTO app_projects__projects
           (id, name, description, status, visibility, target_date, budget_cap_cents, file_ids,
            photo_thumbs, created_by, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [project.id, project.name, project.description, project.status, project.visibility,
      project.target_date, project.budget_cap_cents, project.file_ids, project.photo_thumbs,
      project.created_by, project.created_at, project.updated_at, project.completed_at],
  };
}

/**
 * `visibility` is named in the SET list ONLY by its owner (`owns`). The
 * column's write ACL is `writable_by: ["owner"]`, and the hub counts a column
 * as written when it merely APPEARS in SET — the value being unchanged makes
 * no difference — then appends `AND created_by = <caller>` to the WHERE.
 * Sending it unconditionally therefore narrowed every non-owner's edit to
 * zero rows: the co-editing this table's `write_visibility_scoped` policy
 * exists to allow (another adult fixing a target date) came back as
 * `changed: 0` and surfaced as "This project could not be saved." A
 * project created by the automation is owned by nobody at all, so for
 * those it locked out the entire household, permanently.
 */
export function updateProjectStatement(id, fields, { owns, completedAt, now }) {
  const columns = ["name = ?", "description = ?", "status = ?", "target_date = ?",
                   "budget_cap_cents = ?", "completed_at = ?", "updated_at = ?"];
  const values = [fields.name, fields.description, fields.status, fields.target_date,
                  fields.budget_cap_cents, completedAt, now];
  if (owns) { columns.splice(3, 0, "visibility = ?"); values.splice(3, 0, fields.visibility); }
  return {
    sql: `UPDATE app_projects__projects SET ${columns.join(", ")} WHERE id = ?`,
    params: [...values, id],
  };
}

/**
 * What `project.completed` carries. The exact total, or the field is left off
 * entirely: summing the page of line items in memory published a number that
 * was simply wrong on any project past a page — and this event is the one a
 * household's spending automations read.
 */
export function completedPayload(project, summary) {
  const committedCents = summary?.committedCents ?? null;
  return {
    project_id: project.id, name: project.name,
    ...(committedCents === null ? {} : { committed_cents: committedCents }),
  };
}

// ── Budget lines ─────────────────────────────────────────────────────────────

/**
 * The line item form's inputs as the columns to save: { fields }, or { focus }.
 * No actual typed is not known yet (null), which is not a price of zero.
 */
export function budgetFieldsFrom(form) {
  const label = form.label.trim();
  if (!label) return { focus: "f-label" };
  const estimated = toCents(form.estimate || "0");
  if (!Number.isInteger(estimated) || estimated < 0) return { focus: "f-estimate" };
  const actualRaw = form.actual.trim();
  let actual = null;
  if (actualRaw !== "") {
    actual = toCents(actualRaw);
    if (!Number.isInteger(actual) || actual < 0) return { focus: "f-actual" };
  }
  return { fields: { label, vendor_name: form.vendor.trim(), estimated_cents: estimated, actual_cents: actual, purchased: form.purchased ? 1 : 0 } };
}

export function insertBudgetItemStatement(item) {
  return {
    sql: `INSERT INTO app_projects__budget_items
             (id, project_id, label, vendor_name, estimated_cents, actual_cents, purchased, sort_order, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [item.id, item.project_id, item.label, item.vendor_name, item.estimated_cents,
      item.actual_cents, item.purchased, item.sort_order, item.created_by, item.created_at, item.updated_at],
  };
}

export function updateBudgetItemStatement(id, fields, now) {
  return {
    sql: `UPDATE app_projects__budget_items SET label = ?, vendor_name = ?, estimated_cents = ?,
         actual_cents = ?, purchased = ?, updated_at = ? WHERE id = ?`,
    params: [fields.label, fields.vendor_name, fields.estimated_cents, fields.actual_cents, fields.purchased, now, id],
  };
}

/**
 * The project's committed total once a line item worth `was` (null for a new
 * one) is worth `worth`, and whether that took it over its cap. `beforeCents`
 * is the project's EXACT total with the line as it was, never the total
 * without it: measured that way the item that broke the budget reads as "not
 * over, then over" on every save, and the overrun is announced again each
 * time. An unknown total (null) stays unknown and crosses nothing.
 */
export function budgetCrossing(project, beforeCents, was, worth) {
  const afterCents = beforeCents === null
    ? null
    : beforeCents - (was ? committedOf(was) : 0) + committedOf(worth);
  return { afterCents, crossed: crossedCap(project.budget_cap_cents, beforeCents, afterCents) };
}

// ── Checklist ────────────────────────────────────────────────────────────────

/**
 * Who an item is for once the form is saved. A disabled picker means the
 * roster never arrived: keep what the row already says rather than writing the
 * empty select over it.
 */
export function assigneeFrom({ disabled, value }, existing) {
  return disabled
    ? (existing?.assignee_id ?? null)
    : (value || null);
}

/**
 * Whether an item may be given to this member. The picker only offers members
 * who can open the project, but a picker is not a boundary — and an assignment
 * to someone who cannot see the project is the payload that used to leak its
 * title onto their task list. Somebody already on the item may stay on it.
 */
export function mayAssign(assigneeId, existing, project, members) {
  const assigneeChanged = assigneeId !== (existing?.assignee_id ?? null);
  return !(assigneeChanged && assigneeId && !assignableMembers(project, members).some(m => m.id === assigneeId));
}

export function insertChecklistItemStatement(item) {
  return {
    sql: `INSERT INTO app_projects__checklist_items
           (id, project_id, title, due_date, assignee_id, is_milestone, sort_order, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [item.id, item.project_id, item.title, item.due_date, item.assignee_id,
      item.is_milestone, item.sort_order, item.created_by, item.created_at, item.updated_at],
  };
}

export function updateChecklistItemStatement(id, fields, now) {
  return {
    sql: `UPDATE app_projects__checklist_items SET title = ?, due_date = ?, assignee_id = ?,
         is_milestone = ?, updated_at = ? WHERE id = ?`,
    params: [fields.title, fields.due_date, fields.assignee_id, fields.is_milestone, now, id],
  };
}

export function insertCompletionStatement(completion) {
  return {
    sql: `INSERT INTO app_projects__checklist_completions (id, project_id, item_id, done_by, done_at)
       VALUES (?, ?, ?, ?, ?)`,
    params: [completion.id, completion.project_id, completion.item_id, completion.done_by, completion.done_at],
  };
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * The projects whose children a child-preload really carried, or null when it
 * carried all of them.
 *
 * Each child read is capped, and the caps are shared across every open project.
 * Past the cap the rows simply stop — ordered by project_id, so it is the tail
 * of that ordering that goes missing. Marking every open project "loaded"
 * regardless would leave the tabs reading "No line items yet" over data that is
 * really there. A result sitting exactly at its cap is treated as truncated,
 * and the last project_id in it is dropped too: it is the one that was cut
 * mid-project.
 */
export function fullyLoadedFrom(rows, limit) {
  if (rows.length < limit) return null;              // null = "all of them"
  const ids = rows.map(r => r.project_id);
  const lastCut = ids[ids.length - 1];
  return new Set(ids.filter(id => id !== lastCut));
}

/** One page of `key` for a project, resuming after `cursor` (null = from the top). */
export function childPageRead(projectId, key, cursor, pageSize) {
  const spec = CHILD_ORDERS[key];
  const resume = keysetClause(key, cursor);
  return {
    sql: `SELECT * FROM app_projects__${spec.table} WHERE project_id = ?${resume.sql}`
       + ` ORDER BY ${spec.order} LIMIT ${pageSize}`,
    params: [projectId, ...resume.params],
  };
}

/**
 * The completions of these items, as statements. Chunked at `D1_MAX_BINDS - 1`:
 * D1 refuses a statement carrying more than 100 bound parameters, and one bind
 * here is the project id. A full page of 200 items in one `IN (…)` was 201
 * binds, so any project with ~100 checklist items failed to open at all.
 */
export function completionReads(projectId, itemIds) {
  return chunk(itemIds, D1_MAX_BINDS - 1).map(ids => ({
    sql: `SELECT * FROM app_projects__checklist_completions WHERE project_id = ? AND item_id IN (${ids.map(() => "?").join(", ")})`,
    params: [projectId, ...ids],
  }));
}

// ── What a card and a tab state ──────────────────────────────────────────────

/** A yyyy-mm-dd built from parts — `new Date("2026-08-30")` is UTC midnight and
 *  renders as the 29th west of Greenwich. */
export function fmtDate(value) {
  if (!value) return "";
  const [y, m, d] = String(value).split("-").map(Number);
  if (!y || !m || !d) return String(value);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * The line under a project's name on its card. Totals come from the summary,
 * never from the rows on hand: a card is drawn for every project in the list,
 * including ones whose children were never fetched, and counting those rows
 * showed a real budget as "$0 of $12,000". No summary means no money at all
 * until one is known.
 */
export function cardMeta(project, summary) {
  const money = budgetStatusFrom(project, summary?.committedCents ?? null);
  const progress = progressFrom(summary);
  const meta = [];
  if (project.target_date) meta.push(`Aiming for ${fmtDate(project.target_date)}`);
  if (progress) meta.push(`${progress.done}/${progress.total} done`);
  if (money) meta.push(`${fmtDollars(money.committedCents)} of ${fmtDollars(money.capCents)}`);
  else if (summary?.lineItems) meta.push(`${fmtDollars(summary.committedCents)} budgeted`);
  return meta;
}

/** Counts are the summary's or they are omitted — a tab reading "Budget (200)"
 *  on a project with 900 line items is a number the app has no business
 *  stating. Photo ids live on the project row itself, so that count is always
 *  complete. */
export function tabLabel(tab, project, summary) {
  if (tab === "budget") return summary ? `Budget (${summary.lineItems})` : "Budget";
  if (tab === "checklist") {
    const progress = progressFrom(summary);
    return progress ? `Checklist (${progress.done}/${progress.total})` : "Checklist";
  }
  if (tab === "notes") return summary ? `Decisions (${summary.notes})` : "Decisions";
  return `Photos (${parseFileIds(project.file_ids).length})`;
}

/** The line under a checklist item: when it is due, who it is for, and who closed it. */
export function checklistMeta(item, completion, nameOf) {
  const meta = [];
  if (item.due_date) meta.push(`${completion ? "Was due" : "Due"} ${fmtDate(item.due_date)}`);
  if (item.assignee_id) meta.push(nameOf(item.assignee_id));
  if (completion) meta.push(`Done by ${nameOf(completion.done_by)}`);
  return meta;
}
