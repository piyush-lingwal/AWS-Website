// Prints a Supabase access token for manual API testing of the Android app's
// Bearer path. NOT run by the agent and NOT used by tests.
//
//   SUPABASE_URL=https://xxxx.supabase.co \
//   SUPABASE_PUBLISHABLE_KEY=sb_publishable_... \
//   TEST_EMAIL=admin@example.com TEST_PASSWORD=... \
//   node scripts/get-test-token.mjs
//
// Then:  curl -H "Authorization: Bearer <token>" -H "X-Client: android" \
//             https://<site>/api/media/me
//
// Credentials come only from the environment; nothing is stored or logged
// except the access token on stdout. Treat that token like a password.
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const email = process.env.TEST_EMAIL;
const password = process.env.TEST_PASSWORD;

if (!url || !key || !email || !password) {
  console.error(
    "Missing env. Need SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_PUBLISHABLE_KEY " +
      "(or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY), TEST_EMAIL and TEST_PASSWORD."
  );
  process.exit(2);
}

const supabase = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

const { data, error } = await supabase.auth.signInWithPassword({ email, password });
if (error || !data.session) {
  console.error(`Sign-in failed: ${error?.message ?? "no session returned"}`);
  process.exit(1);
}
console.log(data.session.access_token);
