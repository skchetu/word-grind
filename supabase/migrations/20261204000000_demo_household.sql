-- Marks the guest demo household. A demo household never calls Claude or
-- ElevenLabs: it runs on saved lists, tips and clips, so a visitor can't
-- run up a bill. Members can read the flag (the table's select grant covers
-- it) but not change it: only name and difficulty are updatable.
alter table public.households
  add column is_demo boolean not null default false;
