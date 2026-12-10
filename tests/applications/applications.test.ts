// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanSearch,
  isApplicationId,
  parseListQuery,
  resumePathFromUrl,
  resumePathOf,
  rowToApplication,
  validateReviewPatch,
} from "../../lib/applications/types.ts";

test("rowToApplication reads the registration columns and defaults the review fields", () => {
  const a = rowToApplication({
    id: "7",
    full_name: " Asha Rao ",
    email: "asha@tulas.edu.in",
    phone_number: "+91 9876543210",
    roll_number: "21CS1",
    course: "B.Tech",
    branch: "CSE",
    year: "2nd",
    wing: "Cloud",
    resume_url: "candidates/1_21CS1_cv.pdf",
    date: "2026-03-04",
    time: "10:30",
  });
  assert.equal(a.id, "7");
  assert.equal(a.fullName, "Asha Rao");
  assert.equal(a.reviewStatus, "new");
  assert.equal(a.reviewNote, "");
  assert.equal(a.hasResume, true);
  assert.match(a.submittedAt, /^2026-03-04T/);
});

test("rowToApplication survives missing columns and the university_email alias", () => {
  const a = rowToApplication({ id: 1, university_email: "x@y.z", review_status: "bogus", created_at: "2026-01-02T03:04:05Z" });
  assert.equal(a.email, "x@y.z");
  assert.equal(a.reviewStatus, "new");
  assert.equal(a.hasResume, false);
  assert.equal(a.submittedAt, "2026-01-02T03:04:05.000Z");
  assert.equal(rowToApplication({}).submittedAt, "");
});

test("application ids: uuid or whole number only", () => {
  assert.equal(isApplicationId("3f2b1c9e-4d5a-4b6c-8d7e-9f0a1b2c3d4e"), true);
  assert.equal(isApplicationId("42"), true);
  assert.equal(isApplicationId("42; drop"), false);
  assert.equal(isApplicationId(""), false);
});

test("validateReviewPatch", () => {
  assert.deepEqual(validateReviewPatch({ reviewStatus: "accepted", reviewNote: "  Strong  " }), { ok: true, value: { reviewStatus: "accepted", reviewNote: "Strong" } });
  assert.deepEqual(validateReviewPatch({ reviewNote: "" }), { ok: true, value: { reviewNote: "" } });
  assert.equal(validateReviewPatch({ reviewStatus: "maybe" }).ok, false);
  assert.equal(validateReviewPatch({ reviewNote: "x".repeat(2001) }).ok, false);
  assert.equal(validateReviewPatch({ reviewNote: 4 }).ok, false);
  assert.equal(validateReviewPatch({}).ok, false);
  assert.equal(validateReviewPatch(null).ok, false);
});

test("cleanSearch strips filter syntax", () => {
  assert.equal(cleanSearch("a,b(c)%d*e"), "a b c d e");
  assert.equal(cleanSearch("  Asha   Rao "), "Asha Rao");
  assert.equal(cleanSearch("x".repeat(300)).length, 100);
  assert.equal(cleanSearch(null), "");
  assert.equal(cleanSearch("asha@tulas.edu.in"), "asha@tulas.edu.in");
});

test("parseListQuery", () => {
  const get = (m: Record<string, string>) => ({ get: (k: string) => m[k] ?? null });
  const ok = parseListQuery(get({ q: "asha", status: "shortlisted", wing: "Cloud" }));
  assert.deepEqual(ok, { ok: true, value: { q: "asha", status: "shortlisted", wing: "Cloud" } });
  const all = parseListQuery(get({ status: "all", wing: "all" }));
  assert.deepEqual(all, { ok: true, value: { q: "", status: null, wing: null } });
  assert.equal(parseListQuery(get({ status: "weird" })).ok, false);
});

test("resume path from a bare path, a signed URL or a row", () => {
  assert.equal(resumePathFromUrl("candidates/1_a.pdf"), "candidates/1_a.pdf");
  assert.equal(
    resumePathFromUrl("https://abc.supabase.co/storage/v1/object/sign/resumes/candidates/1_a%20b.pdf?token=xyz"),
    "candidates/1_a b.pdf"
  );
  assert.equal(resumePathFromUrl("https://example.com/other.pdf"), null);
  assert.equal(resumePathFromUrl(""), null);
  assert.equal(resumePathOf({ resume_path: "candidates/p.pdf", resume_url: "ignored" }), "candidates/p.pdf");
  assert.equal(resumePathOf({ resume_url: "candidates/q.pdf" }), "candidates/q.pdf");
  assert.equal(resumePathOf({}), null);
});