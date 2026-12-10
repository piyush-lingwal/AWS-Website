import { RECRUITMENT_CONFIG, RecruitmentConfig, RecruitmentStatus } from "@/config/recruitment";
import { parseDateString, resolveRecruitmentStatus } from "./recruitment/resolve";

// The parsing and status rules live in the pure module lib/recruitment/resolve.ts.
// Server code that needs the live switch uses lib/recruitment/server.ts instead.
export { parseDateString };

/**
 * Format a Date or Date string to "DD-MM-YYYY HH:mm:ss" or "DD-MM-YYYY".
 * Keeps time till seconds only (no milliseconds or timezone strings).
 */
export function formatDateToString(input: string | Date, includeTime = true): string {
  const date = typeof input === "string" ? parseDateString(input) : input;
  if (isNaN(date.getTime())) return "";

  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();

  if (!includeTime) {
    return `${day}-${month}-${year}`;
  }

  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");

  return `${day}-${month}-${year} ${hours}:${minutes}:${seconds}`;
}

/**
 * Get current recruitment configuration.
 */
export function getRecruitmentConfig(): RecruitmentConfig {
  return RECRUITMENT_CONFIG;
}

/**
 * Effective recruitment status from the ENVIRONMENT fallback only ("upcoming", "open" or "closed").
 * Live code should prefer getRecruitmentState() in lib/recruitment/server.ts, which reads the
 * admin switch (site_config) first. In auto mode the status is "closed" after the end date.
 */
export function getRecruitmentStatus(nowDate: Date = new Date()): RecruitmentStatus {
  const config = getRecruitmentConfig();
  const mode = config.statusMode ? String(config.statusMode).trim().toLowerCase() : "";
  return resolveRecruitmentStatus(
    {
      statusMode: mode === "open" || mode === "closed" || mode === "upcoming" ? mode : "auto",
      registrationStartDate: config.registrationStartDate,
      registrationEndDate: config.registrationEndDate,
    },
    nowDate
  );
}

/**
 * Convenience helper to check if recruitment is currently open.
 */
export function isRecruitmentOpen(nowDate: Date = new Date()): boolean {
  const status = getRecruitmentStatus(nowDate);
  return String(status).trim().toLowerCase() === "open";
}

export interface TimeRemaining {
  totalMs: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  isExpired: boolean;
}

/**
 * Calculate time remaining until registration closes.
 */
export function getRegistrationTimeRemaining(nowDate: Date = new Date()): TimeRemaining {
  const config = getRecruitmentConfig();
  const end = parseDateString(config.registrationEndDate).getTime();
  const now = nowDate.getTime();
  const diff = end - now;

  if (diff <= 0) {
    return {
      totalMs: 0,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      isExpired: true,
    };
  }

  const seconds = Math.floor((diff / 1000) % 60);
  const minutes = Math.floor((diff / 1000 / 60) % 60);
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));

  return {
    totalMs: diff,
    days,
    hours,
    minutes,
    seconds,
    isExpired: false,
  };
}

