// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSettings,
  parseDateString,
  parseRecruitmentDate,
  resolveRecruitmentStatus,
  toStoredValue,
  validateRegistrationUpdate,
  type RecruitmentSettings,
} from "../../lib/recruitment/resolve.ts";

const auto: RecruitmentSettings = { statusMode: "auto", registrationStartDate: "01-03-2026 00:00:00", registrationEndDate: "31-03-2026 23:59:59" };
const at = (iso: string) => new Date(iso);

test("auto mode: upcoming before the start, open inside, CLOSED after the end date", () => {
  assert.equal(resolveRecruitmentStatus(auto, new Date(2026, 1, 28, 12)), "upcoming");
  assert.equal(resolveRecruitmentStatus(auto, new Date(2026, 2, 15, 12)), "open");
  assert.equal(resolveRecruitmentStatus(auto, new Date(2026, 3, 1, 0, 0, 1)), "closed");
});

test("an explicit mode wins over the dates", () => {
  assert.equal(resolveRecruitmentStatus({ ...auto, statusMode: "open" }, new Date(2030, 0, 1)), "open");
  assert.equal(resolveRecruitmentStatus({ ...auto, statusMode: "closed" }, new Date(2026, 2, 15)), "closed");
  assert.equal(resolveRecruitmentStatus({ ...auto, statusMode: "upcoming" }, new Date(2026, 2, 15)), "upcoming");
});

test("auto mode with unreadable dates is closed, never open by accident", () => {
  assert.equal(resolveRecruitmentStatus({ statusMode: "auto", registrationStartDate: "soon", registrationEndDate: "later" }, new Date()), "closed");
});

test("parseDateString keeps the old behaviour", () => {
  const d = parseDateString("26-07-2026 10:20:30");
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()], [2026, 6, 26, 10, 20, 30]);
  assert.equal(parseDateString("26-07-2026").getHours(), 0);
  assert.equal(parseDateString("2026-07-26T00:00:00Z").getTime(), at("2026-07-26T00:00:00Z").getTime());
  assert.ok(!Number.isNaN(parseDateString("garbage").getTime()));
  assert.equal(parseRecruitmentDate("garbage"), null);
  assert.equal(parseRecruitmentDate(""), null);
});

test("normalizeSettings reads the stored shape and falls back field by field", () => {
  const fallback: RecruitmentSettings = { statusMode: "open", registrationStartDate: "01-01-2024", registrationEndDate: "31-12-2030" };
  assert.deepEqual(normalizeSettings({ status_mode: "closed", registration_start_date: "01-02-2026", registration_end_date: "02-02-2026" }, fallback), {
    statusMode: "closed",
    registrationStartDate: "01-02-2026",
    registrationEndDate: "02-02-2026",
  });
  assert.deepEqual(normalizeSettings({ status_mode: "weird" }, fallback), fallback);
  assert.deepEqual(normalizeSettings(null, fallback), fallback);
  assert.deepEqual(normalizeSettings("x", fallback), fallback);
  assert.equal(normalizeSettings({ status_mode: " OPEN " }, { ...fallback, statusMode: "closed" }).statusMode, "open");
});

test("toStoredValue uses the snake_case shape the public route has always read", () => {
  assert.deepEqual(toStoredValue({ statusMode: "open", registrationStartDate: "a", registrationEndDate: "b" }), {
    status_mode: "open",
    registration_start_date: "a",
    registration_end_date: "b",
  });
});

test("validateRegistrationUpdate", () => {
  assert.deepEqual(validateRegistrationUpdate({ statusMode: "closed" }), { ok: true, value: { statusMode: "closed" } });
  const dates = validateRegistrationUpdate({ registrationStartDate: "01-03-2026", registrationEndDate: "31-03-2026 23:59:59" });
  assert.ok(dates.ok);
  assert.equal(validateRegistrationUpdate({}).ok, false);
  assert.equal(validateRegistrationUpdate({ statusMode: "maybe" }).ok, false);
  assert.equal(validateRegistrationUpdate({ registrationStartDate: "never" }).ok, false);
  assert.equal(validateRegistrationUpdate(null).ok, false);
  assert.equal(validateRegistrationUpdate([]).ok, false);
  const reversed = validateRegistrationUpdate({ registrationStartDate: "31-03-2026", registrationEndDate: "01-03-2026" });
  assert.equal(reversed.ok, false);
});