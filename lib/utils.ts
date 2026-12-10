import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Moved to lib/names.ts (pure, shared with the Android app). Re-exported so existing imports keep working.
export { formatFullName, cleanFullName } from "./names.ts";
