-- Optional accounts (Google sign-in through Supabase Auth).
--
-- The Data API does not expose new tables automatically in this project, so the browser (signed
-- in, role `authenticated`) is granted only the three per-user tables. Row-level security (enabled
-- in the init migration) still limits every account to its own rows. Everything else, including
-- feedback, reports and study responses, is reached only by the backend's direct connection.

revoke all on public.profiles, public.user_preferences, public.user_zones from anon;
grant select, insert, update, delete on public.profiles, public.user_preferences, public.user_zones to authenticated;

-- "Delete account" in the app. Removing the auth user cascades to profiles, user_preferences and
-- user_zones. Anonymous ratings and reports were never linked to accounts and are not touched.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
