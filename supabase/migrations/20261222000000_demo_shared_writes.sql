-- The guest demo is signed in like any member, so with the publishable key
-- a visitor could call the Data API directly. Rows a household owns are
-- already fenced off by row-level security, but the word bank, its
-- sentences, tips and audio clips are shared by every household. These
-- restrictive policies stop a demo household writing any of them; they
-- apply on top of the existing permissive ones.

create function private.in_demo()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select is_demo from public.households
     where id = (select private.my_household_id())),
    false
  )
$$;

revoke all on function private.in_demo() from public;
grant execute on function private.in_demo() to authenticated;

create policy "Demo can't set word audio" on public.words
  as restrictive for update to authenticated
  using (not (select private.in_demo()));

create policy "Demo can't add sentences" on public.word_sentences
  as restrictive for insert to authenticated
  with check (not (select private.in_demo()));

create policy "Demo can't set sentence audio" on public.word_sentences
  as restrictive for update to authenticated
  using (not (select private.in_demo()));

create policy "Demo can't prune sentences" on public.word_sentences
  as restrictive for delete to authenticated
  using (not (select private.in_demo()));

create policy "Demo can't add tips" on public.tip_cache
  as restrictive for insert to authenticated
  with check (not (select private.in_demo()));

create policy "Demo can't upload clips" on storage.objects
  as restrictive for insert to authenticated
  with check (bucket_id <> 'word-audio' or not (select private.in_demo()));

create policy "Demo can't remove clips" on storage.objects
  as restrictive for delete to authenticated
  using (bucket_id <> 'word-audio' or not (select private.in_demo()));

-- save_week runs as its owner, so policies don't reach the words it adds
-- to the shared bank. A trigger does, whoever the caller is.
create function private.refuse_demo_words()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select private.in_demo()) then
    raise exception 'The demo household can''t add to the word bank';
  end if;
  return new;
end;
$$;

revoke all on function private.refuse_demo_words() from public;

create trigger words_not_from_demo
  before insert on public.words
  for each row execute function private.refuse_demo_words();
