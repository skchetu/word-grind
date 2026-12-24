-- Rebuilds the guest demo: three weeks of lists, tests, drills and a
-- recap, dated from today, so every visitor finds a lived-in household.
-- Called by the demo's own sign-in, and refuses anyone else. Words are
-- picked from the shared bank only if the word and every sentence already
-- have an ElevenLabs clip, so the demo plays the real voice and never
-- records anything.

alter table public.households add column demo_reset_at timestamptz;

-- One finished session with an attempt per word of its week: the first
-- `p_right` answers correct, the rest misspelled by one letter.
create function private.demo_session(
  p_profile uuid, p_week uuid, p_kind text, p_day date, p_right int
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := (p_day + time '19:00') at time zone 'America/Los_Angeles';
  v_session uuid;
begin
  insert into public.sessions (profile_id, week_id, kind, started_at,
    finished_at, score, total)
  values (p_profile, p_week, p_kind, v_at - interval '6 minutes', v_at,
          p_right, 10)
  returning id into v_session;

  insert into public.attempts (session_id, word_id, typed, correct,
    edit_distance, used_hint, ms_to_answer, created_at)
  select v_session, w.id,
    case when ww.position <= p_right then w.text::text
         when w.text ~ '(.)\1' then regexp_replace(w.text::text, '(.)\1', '\1')
         else overlay(w.text::text placing
           case when substr(w.text, 3, 1) = 'e' then 'a' else 'e' end
           from 3 for 1)
    end,
    ww.position <= p_right,
    case when ww.position <= p_right then 0 else 1 end,
    false, 4000 + ww.position * 700, v_at
  from public.week_words ww
  join public.words w on w.id = ww.word_id
  where ww.week_id = p_week;
end;
$$;

revoke all on function private.demo_session(uuid, uuid, text, date, int)
  from public;

create function public.reset_demo()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_home uuid := private.my_household_id();
  v_guest uuid := (select auth.uid());
  v_sam uuid;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_monday date := v_today - (extract(isodow from v_today)::int - 1);
  v_words uuid[];
  v_weeks uuid[] := '{}';
  v_week uuid;
  v_day date;
begin
  if not (select private.in_demo()) then
    raise exception 'reset_demo: not the demo household';
  end if;

  -- A double click, or two visitors at once, shouldn't wipe a drill.
  if (select demo_reset_at > now() - interval '2 minutes'
      from public.households where id = v_home) then
    return;
  end if;

  select id into v_sam from public.profiles
  where household_id = v_home and id <> v_guest
  order by created_at limit 1;
  if v_sam is null then
    raise exception 'reset_demo: the demo household needs a second member';
  end if;

  select array_agg(id) into v_words from (
    select w.id from public.words w
    where w.audio_path is not null
      and (select count(*) from public.word_sentences s
           where s.word_id = w.id) >= 3
      and not exists (select 1 from public.word_sentences s
                      where s.word_id = w.id and s.audio_path is null)
    order by md5(w.id::text)
    limit 30
  ) picked;
  if coalesce(array_length(v_words, 1), 0) < 30 then
    raise exception 'reset_demo: fewer than 30 fully recorded words';
  end if;

  -- Start clean. Deleting the weeks also deletes their words, sessions,
  -- attempts and recap.
  delete from public.weeks where household_id = v_home;
  delete from public.review_state where profile_id in (v_guest, v_sam);
  update public.households
  set name = 'Demo House', difficulty = 3, demo_reset_at = now()
  where id = v_home;
  update public.profiles
  set display_name = case id when v_guest then 'Guest' else 'Sam' end,
      topics = '{science,history}'
  where id in (v_guest, v_sam);

  -- Two weeks ago, last week and this week, ten words each.
  for i in 0..2 loop
    insert into public.weeks (household_id, starts_on, theme, difficulty)
    values (v_home, v_monday - 7 * (2 - i),
            (array['Science and nature', 'History and ideas',
                   'Mixed review'])[i + 1], 3)
    returning id into v_week;
    v_weeks := v_weeks || v_week;
    insert into public.week_words (week_id, word_id, position)
    select v_week, v_words[i * 10 + n], n from generate_series(1, 10) n;
  end loop;

  -- Sunday tests: both took the one two weeks ago; only Sam took last
  -- week's, so the guest has a make-up test waiting.
  perform private.demo_session(v_guest, v_weeks[1], 'test', v_monday - 8, 8);
  perform private.demo_session(v_sam, v_weeks[1], 'test', v_monday - 8, 7);
  perform private.demo_session(v_sam, v_weeks[2], 'test', v_monday - 1, 7);

  -- Daily drills: Sam on each of the last five days, the guest on the two
  -- before today, so both have a streak and today's drill is still open.
  for d in 0..4 loop
    v_day := v_today - d;
    v_week := v_weeks[case when v_day >= v_monday then 3
                           when v_day >= v_monday - 7 then 2 else 1 end];
    perform private.demo_session(v_sam, v_week, 'drill', v_day, 8);
    if d in (1, 2) then
      perform private.demo_session(v_guest, v_week, 'drill', v_day, 9);
    end if;
  end loop;

  -- The guest's Leitner boxes: four older words due, the rest spread over
  -- the coming days, and this week's words unseen, so today's drill
  -- mixes reviews and new words.
  insert into public.review_state (profile_id, word_id, box, due_on,
    correct_streak, lapses)
  select v_guest, v_words[n], 1 + n % 4,
    v_today + case when n % 5 = 0 then -1 else n % 7 + 1 end, n % 3, n % 2
  from generate_series(1, 20) n;

  insert into public.week_recaps (week_id, headline, shared_patterns,
    next_week_focus)
  values (v_weeks[1],
    'Guest wins it 8 to 7, so the bragging rights go to Guest this week!',
    array['Doubled letters dropped (a single c or s where there are two)',
          'One vowel swapped for another in the middle of a word'],
    array['Words with double consonants', 'Unstressed vowels',
          'Latin and Greek roots']);
end;
$$;

revoke all on function public.reset_demo() from public, anon;
grant execute on function public.reset_demo() to authenticated;
