// ============================================================
// Real-world wiring for resolveRequestUser (server only: uses next/headers)
// ============================================================
//
// Plugs next/headers and Supabase into the pure resolver in request-user.ts.
// Cookie sessions are validated with getUser() (never trusted from the cookie
// alone). Bearer tokens are validated with getUser(token) on a stateless
// client, so nothing is stored and no cookies are touched.
//
import { cookies, headers } from "next/headers";
import { createClient as createSupabase, type User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { resolveRequestUser, type ResolvedRequestUser } from "./request-user";

export async function resolveCurrentRequestUser(): Promise<ResolvedRequestUser<User>> {
  const h = await headers();
  return resolveRequestUser<User>({
    authorization: h.get("authorization"),
    header: (name) => h.get(name),
    async getUserForToken(token) {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      if (!url || !key) return null;
      const stateless = createSupabase(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { data, error } = await stateless.auth.getUser(token);
      return error || !data.user ? null : data.user;
    },
    async getCookieSession() {
      const supabase = createClient(await cookies());
      // getUser() validates with the Auth server; getSession() is only used
      // afterwards to read the access token of that same session.
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) return null;
      const { data: s } = await supabase.auth.getSession();
      return { user: data.user, accessToken: s.session?.access_token ?? null };
    },
  });
}
