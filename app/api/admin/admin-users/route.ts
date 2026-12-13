// ============================================================
// GET  /api/admin/admin-users — list dashboard admin accounts   (super_admin)
// POST /api/admin/admin-users — create an admin account          (super_admin)
// ============================================================
//
// Admins sign in at /login with email + password. There is NO public signup:
// only a super admin can create accounts, here.
//
// POST returns a generated temporary password ONCE. It is not stored and
// cannot be retrieved again. The new account is flagged in app_metadata
// (must_change_password), so it can only reach the change-password page until
// the admin chooses their own password.
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { recordAudit } from "@/lib/audit/record";
import { SUPER_ADMIN_ONLY, adminMustChangePassword, validateAdminAccountInput } from "@/lib/auth/roles";
import { generateTempPassword } from "@/lib/auth/passwords";
import { createRateLimiter } from "@/lib/chat/rate-limit";
import { getAdminClient } from "@/lib/supabase/admin";
import type { ApiResponse } from "@/types/certificate";

const NO_STORE = { "Cache-Control": "no-store" };

/** At most 10 admin accounts per super admin every 10 minutes (per server instance). */
const createLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10 });

interface AdminAccountRow {
  id: string;
  email: string | null;
  displayName: string | null;
  role: string;
  createdAt: string;
  lastSignInAt: string | null;
  pendingPassword: boolean;
}

function fail(error: string, status: number, headers?: Record<string, string>) {
  return NextResponse.json({ success: false, error } satisfies ApiResponse, { status, headers });
}

export async function GET() {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  const db = getAdminClient();
  if (!db) return fail("Database not configured.", 500);

  const { data: admins, error } = await db
    .from("admin_users")
    .select("id, role, created_at, created_by")
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[API/admin/admin-users] List error:", error.message);
    return fail("Failed to load admin accounts.", 500);
  }

  const listed = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listed.error) {
    console.error("[API/admin/admin-users] listUsers error:", listed.error.message);
    return fail("Failed to load admin accounts.", 500);
  }
  const users = new Map(listed.data.users.map((u) => [u.id, u]));

  const data: AdminAccountRow[] = (admins ?? []).map((a) => {
    const u = users.get(a.id as string);
    const name = u?.user_metadata?.display_name;
    return {
      id: a.id as string,
      email: u?.email ?? null,
      displayName: typeof name === "string" ? name : null,
      role: a.role as string,
      createdAt: a.created_at as string,
      lastSignInAt: u?.last_sign_in_at ?? null,
      pendingPassword: adminMustChangePassword(u?.app_metadata),
    };
  });

  return NextResponse.json({ success: true, data } satisfies ApiResponse<AdminAccountRow[]>, {
    headers: NO_STORE,
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("Invalid JSON body.", 400);
  }

  const input = validateAdminAccountInput(body);
  if (!input.ok) return fail(input.error, 400);
  const { email, displayName, role } = input.value;

  const limit = createLimiter.check(auth.session.user.id);
  if (!limit.ok) {
    await recordAudit(auth.session, {
      action: "admin_user.create",
      result: "FAILURE",
      metadata: { email, role, reason: "rate_limited" },
    });
    return fail("Too many accounts created. Try again later.", 429, {
      "Retry-After": String(limit.retryAfterSec),
    });
  }

  const db = getAdminClient();
  if (!db) return fail("Database not configured.", 500);

  const temporaryPassword = generateTempPassword();

  // 1) Auth account. createUser fails if the email is already registered, so
  //    this endpoint can never take over an existing account.
  const created = await db.auth.admin.createUser({
    email,
    password: temporaryPassword,
    email_confirm: true,
    user_metadata: { display_name: displayName },
    app_metadata: { must_change_password: true },
  });
  if (created.error || !created.data.user) {
    const message = created.error?.message ?? "";
    const exists = /already|registered|exists/i.test(message);
    if (!exists) console.error("[API/admin/admin-users] createUser error:", message);
    await recordAudit(auth.session, {
      action: "admin_user.create",
      result: "FAILURE",
      metadata: { email, role, reason: exists ? "email_exists" : "create_failed" },
    });
    return fail(
      exists ? "An account with this email already exists." : "Could not create the account.",
      exists ? 409 : 500
    );
  }
  const newUser = created.data.user;

  // 2) Grant admin access. If this fails, undo step 1 so we never leave an
  //    orphan login that has no role.
  const { error: insertError } = await db.from("admin_users").insert({
    id: newUser.id,
    role,
    created_by: auth.session.user.id,
  });
  if (insertError) {
    console.error("[API/admin/admin-users] insert error:", insertError.message);
    const { error: rollbackError } = await db.auth.admin.deleteUser(newUser.id);
    if (rollbackError) {
      console.error("[API/admin/admin-users] ROLLBACK FAILED for", newUser.id, rollbackError.message);
    }
    await recordAudit(auth.session, {
      action: "admin_user.create",
      result: "FAILURE",
      metadata: { email, role, reason: "grant_failed" },
    });
    return fail("Could not grant admin access.", 500);
  }

  // Never put the temporary password in the audit metadata.
  await recordAudit(auth.session, {
    action: "admin_user.create",
    resourceId: newUser.id,
    result: "SUCCESS",
    metadata: { email, displayName, role },
  });

  return NextResponse.json(
    {
      success: true,
      data: { id: newUser.id, email, displayName, role, temporaryPassword },
      message: "Share the temporary password securely. It will not be shown again.",
    } satisfies ApiResponse,
    { status: 201, headers: NO_STORE }
  );
}
