import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { AUDIO_BUCKET } from "./audio-url";
import { synthesize, type ElevenLabsConfig } from "./elevenlabs";
import { maySpend } from "@/lib/demo/household";
import { reportError } from "@/lib/monitoring/report-error";

// One recording to make: the text to read, where to store it, and the row
// whose audio_path points at it.
export type ClipJob = {
  table: "words" | "word_sentences";
  id: string;
  text: string;
  path: string;
};

const weekRowsSchema = z.array(
  z.object({
    word: z.object({
      id: z.string(),
      text: z.string(),
      audio_path: z.string().nullable(),
      word_sentences: z.array(
        z.object({
          id: z.string(),
          sentence: z.string(),
          audio_path: z.string().nullable(),
        }),
      ),
    }),
  }),
);

// The clips a week still needs. Words carried over from earlier weeks may
// already have theirs.
export function clipJobs(rows: unknown): ClipJob[] {
  return weekRowsSchema.parse(rows).flatMap(({ word }) => [
    ...(word.audio_path
      ? []
      : [
          {
            table: "words" as const,
            id: word.id,
            text: word.text,
            path: `words/${word.id}.mp3`,
          },
        ]),
    ...word.word_sentences
      .filter((s) => !s.audio_path)
      .map((s) => ({
        table: "word_sentences" as const,
        id: s.id,
        text: s.sentence,
        path: `sentences/${s.id}.mp3`,
      })),
  ]);
}

export type ClipSteps = {
  record: (text: string) => Promise<ArrayBuffer>;
  store: (path: string, mp3: ArrayBuffer) => Promise<void>;
  link: (job: ClipJob) => Promise<void>;
};

// Makes each clip, a few at a time. A clip that fails is skipped, and that
// word or sentence keeps using the browser voice. Returns how many were made
// and how many failed; the reasons go to the server logs.
export async function makeClips(
  jobs: ClipJob[],
  steps: ClipSteps,
  concurrency = 2,
): Promise<{ made: number; failed: number }> {
  const queue = [...jobs];
  let made = 0;
  let failed = 0;
  async function worker() {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        await steps.store(job.path, await steps.record(job.text));
        await steps.link(job);
        made++;
      } catch (error) {
        reportError("elevenlabs", `Clip for ${job.path} failed`, error);
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { made, failed };
}

// Records every missing clip for a week with ElevenLabs and saves it to
// Supabase Storage. Runs on the server after the week is saved. The guest
// demo records nothing: it only uses words that already have their clips.
export async function recordWeekAudio(
  supabase: SupabaseClient,
  weekId: string,
  config: ElevenLabsConfig,
) {
  if (!(await maySpend(supabase))) return { made: 0, failed: 0 };
  const { data, error } = await supabase
    .from("week_words")
    .select(
      "word:words(id, text, audio_path, word_sentences(id, sentence, audio_path))",
    )
    .eq("week_id", weekId);
  if (error)
    throw new Error(`Loading the week's words failed: ${error.message}`);

  return makeClips(clipJobs(data), clipSteps(supabase, config));
}

// Records the sentences that don't have a clip yet, such as a returning
// word's new sentence. Runs on the server after the drill has loaded.
export async function recordSentenceAudio(
  supabase: SupabaseClient,
  sentences: { id: string; sentence: string; audio_path: string | null }[],
  config: ElevenLabsConfig,
) {
  if (!(await maySpend(supabase))) return { made: 0, failed: 0 };
  const jobs = sentences
    .filter((s) => !s.audio_path)
    .map((s) => ({
      table: "word_sentences" as const,
      id: s.id,
      text: s.sentence,
      path: `sentences/${s.id}.mp3`,
    }));
  return makeClips(jobs, clipSteps(supabase, config));
}

function clipSteps(
  supabase: SupabaseClient,
  config: ElevenLabsConfig,
): ClipSteps {
  return {
    record: (text) => synthesize(text, config),
    async store(path, mp3) {
      const { error } = await supabase.storage
        .from(AUDIO_BUCKET)
        .upload(path, mp3, { contentType: "audio/mpeg" });
      // A clip uploaded by an earlier, interrupted run only needs linking.
      if (error && !("statusCode" in error && error.statusCode === "409")) {
        throw error;
      }
    },
    async link({ table, id, path }) {
      const { error } = await supabase
        .from(table)
        .update({ audio_path: path })
        .eq("id", id);
      if (error) throw error;
    },
  };
}
