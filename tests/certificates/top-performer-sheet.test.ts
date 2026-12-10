// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  TOP_PERFORMER_MAX_ROWS,
  parseTopPerformerMatrix,
  validateTopPerformerRow,
} from "../../lib/certificates/top-performer-sheet.ts";

const HEADER = ["Rank", "Name", "Email", "Roll No", "Course"];
const none = new Set<string>();

test("parses a clean sheet and numbers rows from the header", () => {
  const rows = parseTopPerformerMatrix(
    [HEADER, ["1", "Aarav Sharma", "Aarav@Example.com", "23CS001", "B.Tech CSE"], ["2", "Diya Patel", "diya@example.com", "23CS002", "B.Tech CSE"]],
    none
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { rowNumber: 2, rank: "1", fullName: "Aarav Sharma", email: "aarav@example.com", rollNo: "23CS001", course: "B.Tech CSE", status: "ready", message: "" });
  assert.equal(rows[1].rowNumber, 3);
});

test("finds the header below a title row and accepts aliases in any order", () => {
  const rows = parseTopPerformerMatrix(
    [["Hackathon results"], ["Student Name", "Position", "Roll Number", "Program", "E-mail"], ["Asha", "3", "21CS5", "BCA", "asha@x.io"]],
    none
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rowNumber, 3);
  assert.equal(rows[0].status, "ready");
  assert.equal(rows[0].rank, "3");
});

test("flags bad ranks, names, emails, missing roll/course and duplicates in the file", () => {
  const rows = parseTopPerformerMatrix(
    [
      HEADER,
      ["0", "Asha Rao", "a@x.io", "R1", "C"],
      ["2", "A", "b@x.io", "R2", "C"],
      ["3", "Cara Dan", "not-an-email", "R3", "C"],
      ["4", "Dev Eka", "d@x.io", "", "C"],
      ["5", "Eli Fox", "e@x.io", "R5", ""],
      ["6", "Fay Gil", "f@x.io", "R6", "C"],
      ["7", "Fay Gil", "F@x.io", "R7", "C"],
    ],
    none
  );
  assert.deepEqual(
    rows.map((r) => r.status),
    ["error", "error", "error", "error", "error", "ready", "error"]
  );
  assert.match(rows[0].message, /Rank/);
  assert.match(rows[6].message, /duplicated/);
});

test("emails already on the event are reported, not re-imported", () => {
  const rows = parseTopPerformerMatrix([HEADER, ["1", "Asha Rao", "a@x.io", "R1", "C"]], new Set(["a@x.io"]));
  assert.equal(rows[0].status, "already_added");
});

test("throws a readable error without a header and when over the row limit", () => {
  assert.throws(() => parseTopPerformerMatrix([["Name", "Email"]], none), /Could not find a header row/);
  const many = [HEADER, ...Array.from({ length: TOP_PERFORMER_MAX_ROWS + 1 }, (_, i) => [String(i + 1), `P ${i}`, `p${i}@x.io`, `R${i}`, "C"])];
  assert.throws(() => parseTopPerformerMatrix(many, none), /limited to 500/);
});

test("validateTopPerformerRow caps nothing itself but rejects long emails", () => {
  const long = `${"a".repeat(250)}@x.io`;
  const row = validateTopPerformerRow({ rowNumber: 2, rank: "1", fullName: "Asha", email: long, rollNo: "R", course: "C" }, none, new Set());
  assert.equal(row.status, "error");
});