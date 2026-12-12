-- 7AI, the study assistant (src/app/api/ai/chat/route.ts).
--
-- Every question costs the school a call to the model, so each person gets a
-- number of questions a day. The count lives in the internal schema, where
-- the API cannot read or change it; the one way in is ai_take_turn(), which
-- counts the caller's own question and says how many are left. Nothing else
-- about the conversation is kept in the database: what was asked stays on the
-- person's own device.
--
-- Additive only: a new table in app and a new function. No existing row or
-- table is touched.

CREATE TABLE IF NOT EXISTS app.ai_usage (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  -- The school's day, in Dushanbe: the count starts again at local midnight.
  day date NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day),
  CONSTRAINT ai_usage_requests_check CHECK (requests >= 0)
);
ALTER TABLE app.ai_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.ai_usage FROM PUBLIC, anon, authenticated;

-- Counts one question for the caller and returns how many are left today, or
-- -1 when the day's questions are used up (the question is then not counted).
CREATE OR REPLACE FUNCTION public.ai_take_turn(p_daily_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := (SELECT auth.uid());
  v_day date := (now() AT TIME ZONE 'Asia/Dushanbe')::date;
  v_used integer;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_daily_limit IS NULL OR p_daily_limit < 1 THEN
    RETURN -1;
  END IF;

  INSERT INTO app.ai_usage AS u (user_id, day, requests)
  VALUES (v_user, v_day, 1)
  ON CONFLICT (user_id, day) DO UPDATE
    SET requests = u.requests + 1
    WHERE u.requests < p_daily_limit
  RETURNING u.requests INTO v_used;

  IF v_used IS NULL THEN
    RETURN -1;
  END IF;
  -- The first question of a day clears the caller's earlier days: only
  -- today's count is ever needed.
  IF v_used = 1 THEN
    DELETE FROM app.ai_usage WHERE user_id = v_user AND day < v_day;
  END IF;
  RETURN greatest(p_daily_limit - v_used, 0);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.ai_take_turn(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_take_turn(integer) TO authenticated;
