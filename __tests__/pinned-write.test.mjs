import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { outcomeUnknown, storedDiffers, SAVED_AS_FIRST } from "../src/logic.js";

const err = (props, message = "hub text") => Object.assign(new Error(message), props);

describe("outcomeUnknown", () => {
  it("is unknown with no status, a 400, or a 5xx other than 507", () => {
    for (const e of [new TypeError("Failed to fetch"), err({ status: 0 }), err({ status: 200 }), err({ status: 400 }), err({ status: 500 }), err({ status: 503 })]) {
      expect(outcomeUnknown(e)).toBe(true);
    }
  });
  it("is unknown for a UNIQUE_CONSTRAINT answer, which a retry of a landed create gets", () => {
    expect(outcomeUnknown(err({ status: 400, code: "UNIQUE_CONSTRAINT" }))).toBe(true);
    expect(outcomeUnknown(err({}, "UNIQUE constraint failed: t.id"))).toBe(true);
    // Told by the code or by the message, whatever status it comes with.
    expect(outcomeUnknown(err({ status: 409, code: "UNIQUE_CONSTRAINT" }))).toBe(true);
    expect(outcomeUnknown(err({ status: 409 }, "UNIQUE constraint failed: t.id"))).toBe(true);
  });
  it("is unknown when there is nothing to go on", () => {
    expect(outcomeUnknown(undefined)).toBe(true);
    expect(outcomeUnknown({})).toBe(true);
    expect(outcomeUnknown({ status: 409 })).toBe(false);
  });
  it("is a known refusal for any other 4xx and for 507", () => {
    for (const status of [403, 404, 409, 413, 415, 429, 507]) expect(outcomeUnknown(err({ status }))).toBe(false);
  });
  it("is a known refusal for a line the app worded after a definite changed: 0", () => {
    expect(outcomeUnknown(err({ forUser: true }, "This photo could not be attached."))).toBe(false);
  });
});

describe("storedDiffers", () => {
  const fields = { label: "Tiles", estimated_cents: 1200, actual_cents: null, purchased: 0 };
  it("treats a stored row matching the form as the same, as text", () => {
    expect(storedDiffers({ id: "x", label: "Tiles", estimated_cents: "1200", actual_cents: null, purchased: 0 }, fields)).toBe(false);
  });
  it("sees an edit made since the first try", () => {
    expect(storedDiffers({ label: "Tiles", estimated_cents: 1000, actual_cents: null, purchased: 0 }, fields)).toBe(true);
  });
});

describe("storedDiffers with no row", () => {
  it("differs from anything typed", () => {
    expect(storedDiffers(undefined, { label: "Tiles" })).toBe(true);
  });
});

describe("SAVED_AS_FIRST", () => {
  it("is the guide's line", () => {
    expect(SAVED_AS_FIRST).toBe("Saved as first entered — check it and update what changed.");
  });
});

// The page's own insertPinned, with the database it asks passed in.
describe("saving a new project, line item, checklist item or note", () => {
  const html = readFileSync(new URL("../src/index.html", import.meta.url), "utf8");
  const source = /async function insertPinned\([\s\S]*?\n\}/.exec(html)[0];
  const insertPinned = (db) => new Function("db", "outcomeUnknown", "storedDiffers", "SAVED_AS_FIRST", "console", `return ${source}`)(db, outcomeUnknown, storedDiffers, SAVED_AS_FIRST, { error() {} });
  const insert = { sql: "INSERT", params: ["n1"] }, row = { id: "n1", body: "Hello", created_at: "now" };
  const save = (fail, stored) => insertPinned(async (sql, params) => {
    if (sql === "INSERT") { if (fail) throw fail; return { rows: [] }; }
    expect([sql, params]).toEqual(["SELECT * FROM app_projects__notes WHERE id = ?", ["n1"]]);
    if (stored instanceof Error) throw stored;
    return { rows: stored ? [stored] : [] };
  })("app_projects__notes", insert, row, { body: row.body });

  it("keeps the row it sent when the save is answered", async () => {
    expect(await save()).toEqual({ row, note: "" });
  });
  it("takes the row an earlier try stored, and says when the form was edited since", async () => {
    const lost = err({ status: 400, code: "UNIQUE_CONSTRAINT" });
    expect(await save(lost, { id: "n1", body: "Hello", created_at: "earlier" })).toEqual({ row: { ...row, created_at: "earlier" }, note: "" });
    expect(await save(lost, { id: "n1", body: "First", created_at: "earlier" })).toMatchObject({ row: { body: "First" }, note: SAVED_AS_FIRST });
  });
  it("fails when nothing was stored, when the hub refused it, and when nobody can tell", async () => {
    const down = err({ status: 503 }), refused = err({ status: 403 });
    await expect(save(down, null)).rejects.toBe(down);
    await expect(save(refused, { id: "n1" })).rejects.toBe(refused);
    await expect(save(down, new Error("offline"))).rejects.toThrow("read-back failed");
  });
  it("sends one id per open form", () => {
    expect(html.match(/id: pinnedId\(host\)/g)).toHaveLength(4);
    expect(html).toContain("return host ? (host.dataset.rowId ||= uuid()) : uuid();");
  });
});
