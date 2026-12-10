// ============================================================
// Team sheet parsing — PURE logic (no framework or Node imports)
// ============================================================
//
// Turns the rows of a team spreadsheet (objects keyed by the header text, as
// produced by xlsx sheet_to_json) into rows for POST /api/admin/team-members/bulk-import.
// Extracted unchanged from components/admin/team/TeamTab.tsx so the Android app
// parses sheets with exactly the same rules (shared module).
//
// "Mobile No.", "Roll No." and "Year" may be present in a sheet but have no
// database columns; they are never picked, so they are ignored.
//
// Tested by tests/team/import.test.ts.
//
// ============================================================
export type TeamImportRow = Record<"name" | "email" | "course" | "branch" | "role" | "wing" | "pictureUrl", string> & { _rowIndex: number };

export const TEAM_IMPORT_MAX_ROWS = 200;
export const TEAM_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const TEAM_IMPORT_EXTENSIONS = ["xlsx", "xls", "csv", "ods"] as const;

export const TEAM_TEMPLATE_HEADER = ["Name", "Email", "Mobile No.", "Roll No.", "Course", "Branch", "Year", "Wing", "Role"];

export interface TeamSheetResult {
  rows: TeamImportRow[];
  /** Row problems ("Row 3: Email is missing") or one file-level message. Import is blocked while any exist. */
  errors: string[];
}

export function parseTeamSheetRows(json: ReadonlyArray<Record<string, unknown>>): TeamSheetResult {
  if (json.length === 0) {
    return { rows: [], errors: ["The file appears to be empty or has no data rows."] };
  }
  const rows: TeamImportRow[] = json.map((row, i) => {
    const k: Record<string, unknown> = {};
    Object.keys(row).forEach((key) => {
      k[key.toLowerCase().trim().replace(/\s+/g, "_")] = row[key];
    });
    const pick = (...keys: string[]) => {
      for (const key of keys) if (k[key] !== undefined && String(k[key]).trim()) return String(k[key]).trim();
      return "";
    };
    return {
      _rowIndex: i + 2,
      name: pick("name", "full_name"),
      email: pick("email", "email_id", "e-mail"),
      course: pick("course", "program"),
      branch: pick("branch", "department", "dept"),
      role: pick("role", "position", "designation"),
      wing: pick("wing", "team", "domain"),
      pictureUrl: pick("picture_url", "picture", "pic_url", "photo", "image"),
    };
  });
  const errors: string[] = [];
  rows.forEach((r) => {
    if (!r.name) errors.push(`Row ${r._rowIndex}: Name is missing`);
    if (!r.email) errors.push(`Row ${r._rowIndex}: Email is missing`);
    if (!r.course) errors.push(`Row ${r._rowIndex}: Course is missing`);
  });
  return { rows, errors };
}

/** Lower-case file extension, or "" when there is none. */
export function fileExtension(fileName: string): string {
  const i = fileName.lastIndexOf(".");
  return i < 0 ? "" : fileName.slice(i + 1).toLowerCase();
}

export function isSupportedTeamFile(fileName: string): boolean {
  return (TEAM_IMPORT_EXTENSIONS as readonly string[]).includes(fileExtension(fileName));
}