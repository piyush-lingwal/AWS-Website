// ============================================================
// Top-performer sheet parsing — PURE logic (no framework or Node imports)
// ============================================================
//
// Turns a spreadsheet (rows of cells, already read by xlsx or split from pasted
// text) into validated import rows for POST /api/admin/top-performers/import.
// Extracted unchanged from components/features/TopPerformerImportDialog.tsx so
// the Android app parses sheets with exactly the same rules (shared module).
//
// Tested by tests/certificates/top-performer-sheet.test.ts.
//
// ============================================================
export interface TopPerformerSheetRow {
  rowNumber: number;
  rank: string;
  fullName: string;
  email: string;
  rollNo: string;
  course: string;
  status: "ready" | "error" | "already_added";
  message: string;
}

type FieldKey = "rank" | "fullName" | "email" | "rollNo" | "course";

export const TOP_PERFORMER_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const TOP_PERFORMER_MAX_ROWS = 500;

const HEADER_ALIASES: Record<string, FieldKey> = {
  rank: "rank",
  position: "rank",
  name: "fullName",
  "student name": "fullName",
  "full name": "fullName",
  email: "email",
  "e-mail": "email",
  "email address": "email",
  "roll no": "rollNo",
  "roll no.": "rollNo",
  "roll number": "rollNo",
  "enrollment no": "rollNo",
  "enrolment no": "rollNo",
  course: "course",
  branch: "course",
  program: "course",
};

export const TOP_PERFORMER_FIELD_LABELS: Record<FieldKey, string> = {
  rank: "Rank",
  fullName: "Name",
  email: "Email",
  rollNo: "Roll No",
  course: "Course",
};

function normalizeHeader(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function cellText(value: unknown, limit: number): string {
  return String(value ?? "").trim().slice(0, limit);
}

export function validateTopPerformerRow(
  row: Omit<TopPerformerSheetRow, "status" | "message">,
  existingEmails: ReadonlySet<string>,
  seenEmails: Set<string>
): TopPerformerSheetRow {
  const email = row.email.toLowerCase();
  const validEmail = email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (validEmail && seenEmails.has(email)) {
    return { ...row, status: "error", message: "Email is duplicated in this file." };
  }
  if (validEmail) seenEmails.add(email);

  const rankValue = row.rank.trim();
  const rank = Number(rankValue);
  if (!rankValue || !Number.isSafeInteger(rank) || rank < 1 || rank > 2147483647) {
    return { ...row, status: "error", message: "Rank must be a whole number >= 1." };
  }
  if (row.fullName.length < 2) {
    return { ...row, status: "error", message: "Name must be at least 2 characters." };
  }
  if (!validEmail) {
    return { ...row, status: "error", message: "Enter a valid email address." };
  }
  if (!row.rollNo) {
    return { ...row, status: "error", message: "Roll No is required." };
  }
  if (!row.course) {
    return { ...row, status: "error", message: "Course is required." };
  }
  if (existingEmails.has(email)) {
    return { ...row, status: "already_added", message: "Already added to this event." };
  }
  return { ...row, status: "ready", message: "" };
}

/**
 * Finds the header row (it must contain Rank, Name, Email, Roll No and Course in any
 * order) and validates every data row. Throws an Error with a message for the user.
 */
export function parseTopPerformerMatrix(matrix: unknown[][], existingEmails: ReadonlySet<string>): TopPerformerSheetRow[] {
  let headerIndex = -1;
  let columns: Partial<Record<FieldKey, number>> = {};
  for (let i = 0; i < matrix.length; i += 1) {
    const mapped: typeof columns = {};
    (matrix[i] || []).forEach((value, columnIndex) => {
      const key = HEADER_ALIASES[normalizeHeader(value)];
      if (key && mapped[key] === undefined) mapped[key] = columnIndex;
    });
    if (["rank", "fullName", "email", "rollNo", "course"].every((key) => mapped[key as keyof typeof mapped] !== undefined)) {
      headerIndex = i;
      columns = mapped;
      break;
    }
  }
  if (headerIndex < 0) {
    throw new Error("Could not find a header row. Include Rank, Name, Email, Roll No, and Course.");
  }

  const dataRows = matrix.slice(headerIndex + 1).filter((cells) => cells.some((value) => String(value ?? "").trim()));
  if (dataRows.length > TOP_PERFORMER_MAX_ROWS) throw new Error(`The import is limited to ${TOP_PERFORMER_MAX_ROWS} rows.`);

  const seenEmails = new Set<string>();
  return dataRows.map((cells, index) => {
    const getCell = (key: keyof typeof columns, maxLength: number) => cellText(cells[columns[key] ?? -1], maxLength);
    const rawEmail = getCell("email", 254).toLowerCase();
    const row = {
      rowNumber: headerIndex + index + 2,
      rank: getCell("rank", 32),
      fullName: getCell("fullName", 100),
      email: rawEmail,
      rollNo: getCell("rollNo", 100),
      course: getCell("course", 100),
    };
    return validateTopPerformerRow(row, existingEmails, seenEmails);
  });
}