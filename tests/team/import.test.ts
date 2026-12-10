// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { TEAM_TEMPLATE_HEADER, fileExtension, isSupportedTeamFile, parseTeamSheetRows } from "../../lib/team/import.ts";

test("maps the template columns and ignores ones without a database column", () => {
  const { rows, errors } = parseTeamSheetRows([
    { Name: " Piyush ", Email: "p@x.io", "Mobile No.": "9", "Roll No.": "1", Course: "B.Tech", Branch: "CSE", Year: "4th", Wing: "", Role: "Leader" },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows[0], { _rowIndex: 2, name: "Piyush", email: "p@x.io", course: "B.Tech", branch: "CSE", role: "Leader", wing: "", pictureUrl: "" });
});

test("accepts header aliases", () => {
  const { rows } = parseTeamSheetRows([{ "Full Name": "A B", "Email ID": "a@x.io", Program: "BCA", Department: "IT", Designation: "Lead", Team: "Tech", Photo: "https://x/p.jpg" }]);
  assert.deepEqual(rows[0], { _rowIndex: 2, name: "A B", email: "a@x.io", course: "BCA", branch: "IT", role: "Lead", wing: "Tech", pictureUrl: "https://x/p.jpg" });
});

test("reports each missing required field with its sheet row number", () => {
  const { errors } = parseTeamSheetRows([{ Name: "A", Email: "a@x.io", Course: "C" }, { Name: "", Email: "", Course: "" }]);
  assert.deepEqual(errors, ["Row 3: Name is missing", "Row 3: Email is missing", "Row 3: Course is missing"]);
});

test("an empty sheet is a single readable error", () => {
  assert.deepEqual(parseTeamSheetRows([]), { rows: [], errors: ["The file appears to be empty or has no data rows."] });
});

test("file extensions", () => {
  assert.equal(fileExtension("Team.XLSX"), "xlsx");
  assert.equal(fileExtension("noext"), "");
  assert.equal(isSupportedTeamFile("a.csv"), true);
  assert.equal(isSupportedTeamFile("a.ods"), true);
  assert.equal(isSupportedTeamFile("a.pdf"), false);
  assert.equal(TEAM_TEMPLATE_HEADER.length, 9);
});