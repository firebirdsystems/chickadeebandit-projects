import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  STATUSES, STATUS_LABELS, VISIBILITY_LABELS,
  toCents, fmtDollars, centsInput, budgetTotals, committedOf, budgetStatusFrom, crossedCap,
  summaryFromRows, summaryFromAggregates, progressFrom, checklistProgress,
  navigationGate, completionIndex, completionOf, isDone, sortChecklist,
  configureTenant, configureMembers, membersFromContext, isSupervisor, canSeeProject,
  canEditChild, canUncompleteItem, isUndeletableWhilePrivate, assignableMembers,
  writeOrThrow, rewriteFileIds, parseFileIds, parsePhotoThumbs, photoThumbsFor,
  toggleDecision, announcedMilestoneIds, chunk, mergeById,
  compareBudgetRows, compareNoteRows, compareProjectRows, loadProjectTail, cursorFrom,
  failureLine, uploadFailureLine,
} from "../src/logic.js";
import { mayAssign } from "../src/page-logic.js";

const ids = (rows) => rows.map(r => r.id);
const refusal = (promise) => promise.then(() => null, e => ({ message: e.message, forUser: e.forUser }));

afterEach(() => configureTenant());

describe("the choices a project offers", () => {
  it("four statuses, each with the name the page shows", () => {
    expect(STATUSES.map(s => STATUS_LABELS[s])).toEqual(["Planning", "In progress", "On hold", "Done"]);
  });
  it("three audiences, each with the name the page shows", () => {
    expect(VISIBILITY_LABELS).toEqual({ everyone: "Everyone", adults: "Adults only", private: "Only me" });
  });
});

describe("money that is missing or unreadable", () => {
  it("is never read as a price", () => {
    expect(toCents(undefined)).toBeNaN();
    expect(toCents(Infinity)).toBeNaN();
  });
  it("is shown as a dash, never as zero dollars", () => {
    for (const value of [null, undefined, "", "abc", NaN]) expect(fmtDollars(value)).toBe("—");
    expect(fmtDollars(0)).toBe("$0.00");
  });
  it("starts an edit form at 0.00 when there is no amount", () => {
    expect(centsInput(null)).toBe("0.00");
    expect(centsInput(1205)).toBe("12.05");
  });
});

describe("what the line items add up to", () => {
  it("takes the real price where there is one and the estimate elsewhere, and counts what was bought", () => {
    const items = [
      { estimated_cents: 10000, actual_cents: 12500, purchased: 1 },
      { estimated_cents: 4000, actual_cents: null, purchased: 0 },
      { estimated_cents: 3000, actual_cents: 0, purchased: 1 },
      { estimated_cents: 500, purchased: 0 },
      { estimated_cents: 700, purchased: 0 },
    ];
    expect(budgetTotals(items)).toEqual({
      estimatedCents: 18200, actualCents: 12500, committedCents: 17700,
      purchasedCount: 2, knownActuals: 2, lineItems: 5,
    });
  });
  it("one unreadable amount does not spoil the total: an unreadable price falls back to the estimate", () => {
    const items = [
      { estimated_cents: 1000, actual_cents: "abc" },
      { estimated_cents: "abc", actual_cents: null },
      { estimated_cents: 200, actual_cents: 300 },
    ];
    expect(budgetTotals(items)).toMatchObject({ estimatedCents: 1200, actualCents: 300, committedCents: 1300, knownActuals: 1 });
    expect(items.map(committedOf)).toEqual([1000, 0, 300]);
  });
  it("a line with no price field is worth its estimate, and no line is worth nothing", () => {
    expect(committedOf({ estimated_cents: 800 })).toBe(800);
    expect(committedOf(null)).toBe(0);
  });
});

describe("a project against its budget", () => {
  it("is nothing at all without a budget or without an exact total", () => {
    for (const cap of [null, undefined, 0]) expect(budgetStatusFrom({ budget_cap_cents: cap }, 500)).toBeNull();
    expect(budgetStatusFrom(undefined, 500)).toBeNull();
    for (const total of [null, undefined]) expect(budgetStatusFrom({ budget_cap_cents: 1000 }, total)).toBeNull();
  });
  it("spending exactly the budget is full, not over", () => {
    expect(budgetStatusFrom({ budget_cap_cents: 1000 }, 1000))
      .toEqual({ capCents: 1000, committedCents: 1000, remainingCents: 0, pct: 100, over: false });
  });
  it("a cent over is over, with the bar still at 100", () => {
    expect(budgetStatusFrom({ budget_cap_cents: 1000 }, 1001)).toMatchObject({ remainingCents: -1, pct: 100, over: true });
  });
  it("going over is announced only from a known total at or under the budget to a known one above it", () => {
    expect(crossedCap(1000, 1000, 1001)).toBe(true);
    expect(crossedCap(1000, 900, 1000)).toBe(false);
    expect(crossedCap(1000, 1001, 1500)).toBe(false);
    for (const cap of [null, undefined, 0]) expect(crossedCap(cap, 0, 500)).toBe(false);
    for (const before of [null, undefined]) expect(crossedCap(1000, before, 5000)).toBe(false);
    for (const after of [null, undefined]) expect(crossedCap(1000, 0, after)).toBe(false);
  });
});

describe("a project's summary", () => {
  const items = [{ estimated_cents: 1000, actual_cents: 1500 }, { estimated_cents: 200, actual_cents: null }];
  const checklist = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
  let closed;
  beforeEach(() => { closed = completionIndex([{ item_id: "c2", done_by: "a1" }]); });

  it("counts every row it is given", () => {
    expect(summaryFromRows(items, checklist, closed, [{ id: "n1" }])).toEqual({
      lineItems: 2, committedCents: 1700, estimatedCents: 1200, checklistItems: 3, checklistDone: 1, notes: 1,
    });
    expect(summaryFromRows([], [], closed).notes).toBe(0);
  });
  it("read from the database's counts, is the same summary; a project with no rows is all zeros", () => {
    expect(summaryFromAggregates(
      { line_items: 2, committed_cents: 1700, estimated_cents: "1200" }, { items: 3, done: 1 }, { notes: 1 },
    )).toEqual({ lineItems: 2, committedCents: 1700, estimatedCents: 1200, checklistItems: 3, checklistDone: 1, notes: 1 });
    const zeros = { lineItems: 0, committedCents: 0, estimatedCents: 0, checklistItems: 0, checklistDone: 0, notes: 0 };
    expect(summaryFromAggregates(undefined, undefined, undefined)).toEqual(zeros);
    expect(summaryFromAggregates({ line_items: "x", committed_cents: null }, { items: null }, {})).toEqual(zeros);
  });
  it("progress is a rounded percentage, from a summary or from the rows", () => {
    expect(progressFrom({ checklistItems: 3, checklistDone: 1 })).toEqual({ done: 1, total: 3, pct: 33 });
    expect(checklistProgress(checklist, closed)).toEqual({ done: 1, total: 3, pct: 33 });
  });
});

describe("which navigation is current", () => {
  it("is the last one started, and looking does not start one", () => {
    const gate = navigationGate();
    const first = gate.begin();
    const second = gate.begin();
    expect(second).toBeGreaterThan(first);
    expect(gate.peek()).toBe(second);
    expect([gate.current(first), gate.current(second)]).toEqual([false, true]);
  });
});

describe("whether an item is done", () => {
  it("is no when nothing is known about it", () => {
    expect(completionIndex(undefined).size).toBe(0);
    expect(completionOf({ id: "c1" }, undefined)).toBeNull();
    expect(completionOf({ id: "c1" }, {})).toBeNull();
    expect(isDone(undefined, completionIndex([{ item_id: "c1" }]))).toBe(false);
  });
});

describe("checklist order", () => {
  it("milestones, then the arranged order, then the date due with undated last, then the oldest", () => {
    const rows = [
      { id: "undated-new", created_at: "2026-09-03" },
      { id: "undated-old", created_at: "2026-09-01" },
      { id: "undated-mid", created_at: "2026-09-02" },
      { id: "arranged-second", sort_order: 2, due_date: "2026-01-01" },
      { id: "arranged-first", sort_order: 1, due_date: "2026-12-01" },
      { id: "due-later", due_date: "2026-10-09", created_at: "2026-09-01" },
      { id: "due-sooner", due_date: "2026-10-02", created_at: "2026-09-09" },
      { id: "same-day-older", due_date: "2026-10-09", created_at: "2026-08-01" },
      { id: "milestone", is_milestone: 1, sort_order: 9 },
    ];
    const expected = ["milestone", "due-sooner", "same-day-older", "due-later",
      "undated-old", "undated-mid", "undated-new", "arranged-first", "arranged-second"];
    expect(ids(sortChecklist(rows))).toEqual(expected);
    expect(ids(sortChecklist([...rows].reverse()))).toEqual(expected);
  });
  it("an item with no time stored comes before those with one", () => {
    const rows = [{ id: "timed", created_at: "2026-09-03" }, { id: "untimed" }];
    expect(ids(sortChecklist(rows))).toEqual(["untimed", "timed"]);
    expect(ids(sortChecklist([...rows].reverse()))).toEqual(["untimed", "timed"]);
  });
});

describe("the order rows are shown in", () => {
  const bothWays = (rows, compare, expected) => {
    expect(ids([...rows].sort(compare))).toEqual(expected);
    expect(ids([...rows].reverse().sort(compare))).toEqual(expected);
  };
  it("line items: the arranged order, then the oldest, then id", () => {
    bothWays([
      { id: "e", sort_order: 1, created_at: "2026-01-01" },
      { id: "c", created_at: "2026-09-02" },
      { id: "b", sort_order: 0, created_at: "2026-09-01" },
      { id: "a", sort_order: 0, created_at: "2026-09-01" },
      { id: "d", sort_order: 0 },
    ], compareBudgetRows, ["d", "a", "b", "c", "e"]);
  });
  it("decisions: the newest, then id, with an untimed one last", () => {
    bothWays([
      { id: "z" },
      { id: "b", created_at: "2026-09-01" },
      { id: "a", created_at: "2026-09-01" },
      { id: "c", created_at: "2026-09-02" },
    ], compareNoteRows, ["c", "a", "b", "z"]);
  });
  it("projects: open ones, then the soonest goal with no goal last, then the oldest, then id", () => {
    bothWays([
      { id: "done", completed_at: "2026-09-01", target_date: "2026-01-01" },
      { id: "no-goal-b", completed_at: null, target_date: null, created_at: "2026-09-02" },
      { id: "no-goal-a", target_date: undefined, created_at: "2026-09-02" },
      { id: "no-goal-old", target_date: null, created_at: "2026-09-01" },
      { id: "later", target_date: "2026-12-01" },
      { id: "sooner", target_date: "2026-10-01", created_at: "2026-09-09" },
    ], compareProjectRows, ["sooner", "later", "no-goal-old", "no-goal-a", "no-goal-b", "done"]);
  });
  it("rows that match in everything are equal", () => {
    for (const compare of [compareBudgetRows, compareNoteRows, compareProjectRows]) expect(compare({}, {})).toBe(0);
  });
});

describe("the member list", () => {
  it("a failed read says so instead of being an empty household", () => {
    expect(() => membersFromContext(false, { "family.members": [] })).toThrow("family.members request failed");
    expect(() => membersFromContext(true, { $errors: ["family.members"], "family.members": [] })).toThrow("family.members did not resolve");
    expect(() => membersFromContext(true, null)).toThrow("family.members missing from the response");
    expect(() => membersFromContext(true, {})).toThrow("family.members missing from the response");
  });
  it("another key failing does not lose it", () => {
    expect(membersFromContext(true, { $errors: ["family.pets"], "family.members": [{ id: "a1" }] })).toEqual([{ id: "a1" }]);
  });
});

describe("who supervises", () => {
  const steward = { id: "s1", role: "adult", isAdmin: true };
  const adult = { id: "a1", role: "adult", isAdmin: false };

  it("no member is no supervisor, in any kind of space", () => {
    for (const spaceKind of ["general", "roster", "coparenting"]) {
      configureTenant({ kind: "shared_space", spaceKind, isAdmin: true, viewerId: "s1" });
      expect(isSupervisor(null)).toBe(false);
    }
  });
  it("a home is one unless the hub says it is a space", () => {
    configureTenant({ isAdmin: false, viewerId: "a1" });
    expect(isSupervisor(adult)).toBe(true);
  });
  it("in a general space, the viewer by their session and anybody else by the member list", () => {
    configureTenant({ kind: "shared_space", spaceKind: "general", isAdmin: true, viewerId: "a1" });
    expect(isSupervisor(adult)).toBe(true);
    expect(isSupervisor(steward)).toBe(true);
    expect(isSupervisor({ id: "a2", role: "adult" })).toBe(false);
    configureTenant({ kind: "shared_space", spaceKind: "general", viewerId: "s1" });
    expect(isSupervisor(steward)).toBe(false);
  });
  it("in a roster, before the member list loads, only the viewer whose session says so", () => {
    configureTenant({ kind: "shared_space", spaceKind: "roster", isAdmin: true, viewerId: "s1" });
    expect([steward, adult].map(isSupervisor)).toEqual([true, false]);
    configureTenant({ kind: "shared_space", spaceKind: "roster", viewerId: "s1" });
    expect(isSupervisor(steward)).toBe(false);
  });
  it("a member list with nobody usable in it leaves no steward", () => {
    configureTenant({ kind: "shared_space", spaceKind: "roster", isAdmin: true, viewerId: "s1" });
    configureMembers([null, adult]);
    expect(isSupervisor(steward)).toBe(false);
    configureMembers(undefined);
    expect(canSeeProject({ created_by: "s1", visibility: "everyone" }, adult)).toBe(false);
  });
});

describe("a row that is not there", () => {
  const kid = { id: "k1", role: "child" };
  const shared = { id: "p1", visibility: "everyone", created_by: "a1" };
  it("belongs to nobody", () => {
    expect(canEditChild(undefined, shared, kid)).toBe(false);
    expect(canUncompleteItem(undefined, shared, kid)).toBe(false);
    expect(isUndeletableWhilePrivate(undefined, kid)).toBe(false);
    expect(assignableMembers(shared, undefined)).toEqual([]);
  });
});

describe("giving an item to one of several members who can open the project", () => {
  it("is allowed", () => {
    const shared = { id: "p1", visibility: "everyone", created_by: "a1" };
    const members = [{ id: "a1", role: "adult" }, { id: "a2", role: "adult" }, { id: "k1", role: "child" }];
    expect(mayAssign("k1", null, shared, members)).toBe(true);
  });
});

describe("a write that must land", () => {
  it("one that changed nothing is refused in the app's own words", async () => {
    for (const answer of [{ changed: 0 }, {}, undefined]) {
      expect(await refusal(writeOrThrow(async () => answer, { sql: "", params: [], refusal: "Not saved." })))
        .toEqual({ message: "Not saved.", forUser: true });
    }
  });
  it("in the demo it always lands, without asking a database", async () => {
    expect(await writeOrThrow(null, { live: false })).toEqual({ rows: [], changed: 1 });
  });
});

describe("changing a project's photos", () => {
  const T0 = "2026-09-04T09:00:00.000Z";
  const T1 = "2026-09-04T09:00:05.000Z";
  const row = (over = {}) => ({ id: "p1", file_ids: '["f1"]', photo_thumbs: "{}", updated_at: T0, ...over });
  const add = (list) => [...list, "f2"];

  it("is stamped with the time of the change, or just past the stored stamp when the clock is behind it", async () => {
    const project = row();
    await rewriteFileIds(async () => ({ changed: 1 }), project, add, "No.", { now: () => T1 });
    expect(project).toMatchObject({ file_ids: '["f1","f2"]', updated_at: T1 });
    const ahead = row({ updated_at: T1 });
    await rewriteFileIds(async () => ({ changed: 1 }), ahead, add, "No.", { now: () => T0 });
    expect(ahead.updated_at).toBe("2026-09-04T09:00:05.001Z");
  });
  it("without a clock given, uses a real time", async () => {
    const project = row({ updated_at: "2000-01-01T00:00:00.000Z" });
    await rewriteFileIds(async () => ({ changed: 1 }), project, add, "No.");
    expect(project.updated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(Date.parse(project.updated_at)).toBeGreaterThan(Date.parse("2000-01-01T00:00:01.000Z"));
  });
  it("reads this project again when somebody else changed it first, and adds to what they left", async () => {
    const project = row();
    const reads = [];
    let writes = 0;
    await rewriteFileIds(async (sql, params) => {
      if (sql.startsWith("UPDATE")) return writes++ ? { changed: 1 } : undefined;
      reads.push(params);
      return { rows: [row({ file_ids: '["f9"]', updated_at: T1 })] };
    }, project, add, "No.", { now: () => T0 });
    expect(reads).toEqual([["p1"]]);
    expect(project.file_ids).toBe('["f9","f2"]');
  });
  it("is refused in the app's own words when the project is gone, or keeps changing", async () => {
    for (const answer of [{ rows: [] }, {}]) {
      expect(await refusal(rewriteFileIds(async () => answer, row(), add, "Not added."))).toEqual({ message: "Not added.", forUser: true });
    }
    expect(await refusal(rewriteFileIds(async () => ({ rows: [row()] }), row(), add, "Not added."))).toEqual({ message: "Not added.", forUser: true });
  });
  it("nothing stored, or something unreadable, is no photos and no small copies", () => {
    expect(parseFileIds(null)).toEqual([]);
    expect(parsePhotoThumbs("{")).toEqual({});
    expect(photoThumbsFor(["f1", "f2"], { f1: "t1" })).toEqual({ f1: "t1" });
    expect(Object.keys(photoThumbsFor(["f1", "f2"], { f1: "t1" }))).toEqual(["f1"]);
  });
});

describe("ticking an item", () => {
  const kid = { id: "k1", role: "child" };
  const shared = { id: "p1", visibility: "everyone", created_by: "a1" };
  it("says who can reopen it, by id when no name is known", () => {
    expect(toggleDecision({ id: "c1" }, shared, kid, completionIndex([{ item_id: "c1", done_by: "a1" }])).reason)
      .toBe("Only a1 can reopen this — they are the one who closed it.");
  });
  it("says so when the project is not theirs to tick", () => {
    expect(toggleDecision({ id: "c1" }, { ...shared, visibility: "adults" }, kid, completionIndex([])))
      .toEqual({ action: "denied", reason: "You cannot tick off items on this project." });
  });
  it("with no rows on hand, no milestone counts as announced", () => {
    expect(announcedMilestoneIds(undefined, [{ item_id: "m1" }]).size).toBe(0);
    expect(announcedMilestoneIds([{ id: "m1", is_milestone: 1 }], undefined).size).toBe(0);
  });
});

describe("pages of rows", () => {
  it("are cut one to a run at the smallest, and never at less", () => {
    expect(chunk(["a", "b"], 1)).toEqual([["a"], ["b"]]);
    expect(() => chunk(["a"], 0)).toThrow("chunk size must be >= 1");
  });
  it("resume after the last row held, by every column the tab is ordered by", () => {
    const row = { id: "c1", sort_order: 3, created_at: "2026-09-01" };
    expect(cursorFrom(row, "budget")).toEqual([3, "2026-09-01", "c1"]);
    expect(cursorFrom(row, "checklist")).toEqual([3, "2026-09-01", "c1"]);
    expect(cursorFrom(row, "notes")).toEqual(["2026-09-01", "c1"]);
  });
  it("nothing arriving changes nothing, and the first page needs nothing before it", () => {
    expect(mergeById([{ id: "a" }], undefined)).toEqual([{ id: "a" }]);
    expect(mergeById(undefined, undefined)).toEqual([]);
    expect(mergeById(undefined, [{ id: "a" }])).toEqual([{ id: "a" }]);
  });
  it("the rest of the list stops at an answer with no rows", async () => {
    const seen = [];
    await loadProjectTail({ db: async () => ({}), sql: "", pageSize: 2 }, undefined, rows => seen.push(...rows));
    expect(seen).toEqual([]);
  });
  it("the rest of the list hands each project over once, even one read twice", async () => {
    const pages = [[{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }], []];
    const handed = [];
    await loadProjectTail({ db: async () => ({ rows: pages.shift() }), sql: "", pageSize: 2 }, undefined, rows => handed.push(ids(rows)));
    expect(handed).toEqual([["a", "b"], ["c"]]);
  });
});

describe("a save that was refused", () => {
  const words = { action: "save the note", thing: "note" };
  it("does not guess who changed the row when it could not be read again", () => {
    expect(failureLine({ status: 409 }, { ...words, found: null })).toBe("Couldn’t save the note — try again.");
  });
  it("does not call a row removed that is still there", () => {
    expect(failureLine({ status: 404 }, { ...words, found: true, guarded: true })).toBe("This note was changed by someone else — check it first.");
  });
});

describe("an upload that failed with no reason given", () => {
  it("can be tried again", () => {
    expect(uploadFailureLine(undefined, { action: "add this photo", thing: "photo" })).toBe("Couldn’t add this photo — try again.");
  });
});
