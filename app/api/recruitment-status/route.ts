import { NextResponse } from "next/server";
import { getRecruitmentState } from "@/lib/recruitment/server";

export const revalidate = 10; // revalidate every 10 seconds

/**
 * Public: are registrations upcoming, open or closed.
 * The answer comes from the admin switch (site_config), resolved in
 * lib/recruitment/server.ts, with the environment variable as fallback.
 */
export async function GET() {
  const state = await getRecruitmentState();
  return NextResponse.json({
    status: state.status,
    statusMode: state.statusMode,
    registrationStartDate: state.registrationStartDate,
    registrationEndDate: state.registrationEndDate,
  });
}