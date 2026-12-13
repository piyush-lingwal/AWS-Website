-- ============================================================
-- 20261212000001 - bump_notification() (ADDITIVE, SAFE TO RE-RUN)
-- ============================================================
-- Already applied to production (AWS SBG, szzjbjzardmqesiyblux) on 2026-12-12
-- through the Supabase MCP as migration ump_notification. Kept here so a
-- fresh database gets it. lib/notifications/server.ts falls back to a
-- non-atomic update while it is missing.

-- bump_notification(p_id, p_increment): adds p_increment to group_count in ONE
-- UPDATE, makes the row unread again and returns the new count (NULL when the
-- row does not exist), so concurrent grouped notifications never lose an
-- increment. lib/notifications/server.ts calls it. service_role only.
-- Not part of the older 20261122000002_notifications.sql: on a database that
-- already has this migration applied, run just this function block by hand.
CREATE OR REPLACE FUNCTION public.bump_notification(p_id UUID, p_increment INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  new_count INTEGER;
BEGIN
  IF p_increment IS NULL OR p_increment < 1 THEN
    RAISE EXCEPTION 'bump_notification: p_increment must be at least 1'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.notifications
     SET group_count = group_count + p_increment,
         read_at     = NULL,
         updated_at  = now()
   WHERE id = p_id
  RETURNING group_count INTO new_count;

  RETURN new_count;
END;
$$;

REVOKE ALL ON FUNCTION public.bump_notification(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_notification(UUID, INTEGER) TO service_role;
NOTIFY pgrst, 'reload schema';
