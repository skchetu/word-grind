import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { canCallClaude } from "@/lib/ai/calls";
import { recordSentenceAudio, recordWeekAudio } from "@/lib/speech/clips";

import { isDemoHousehold, maySpend } from "./household";

type Result = { data?: unknown; error?: unknown; count?: number };

// A stand-in Supabase client: every query on a table resolves to that
// table's canned result, whatever filters are chained on.
function fakeClient(tables: Record<string, Result>) {
  const from = vi.fn((table: string) => {
    const result = { data: null, error: null, ...tables[table] };
    const query: Record<string, unknown> = {
      then: (resolve: (r: Result) => unknown) => resolve(result),
    };
    for (const step of ["select", "eq", "gte", "in", "order"]) {
      query[step] = () => query;
    }
    query.maybeSingle = () => Promise.resolve(result);
    return query;
  });
  return { client: { from } as unknown as SupabaseClient, from };
}

const VOICE = { apiKey: "key", voiceId: "voice" };

describe("isDemoHousehold", () => {
  it("reads the household's flag", async () => {
    const demo = fakeClient({ households: { data: { is_demo: true } } });
    const real = fakeClient({ households: { data: { is_demo: false } } });
    expect(await isDemoHousehold(demo.client)).toBe(true);
    expect(await isDemoHousehold(real.client)).toBe(false);
  });

  it("is unknown when the flag can't be read", async () => {
    const failed = fakeClient({ households: { error: { message: "down" } } });
    const missing = fakeClient({ households: { data: null } });
    expect(await isDemoHousehold(failed.client)).toBeNull();
    expect(await isDemoHousehold(missing.client)).toBeNull();
  });

  it("only allows spending for a household known to be real", async () => {
    const real = fakeClient({ households: { data: { is_demo: false } } });
    const failed = fakeClient({ households: { error: { message: "down" } } });
    expect(await maySpend(real.client)).toBe(true);
    expect(await maySpend(failed.client)).toBe(false);
  });
});

describe("spend guards", () => {
  it("never lets the demo call Claude, even under the limit", async () => {
    const demo = fakeClient({
      households: { data: { is_demo: true } },
      ai_calls: { count: 0 },
    });
    const real = fakeClient({
      households: { data: { is_demo: false } },
      ai_calls: { count: 0 },
    });
    expect(await canCallClaude(demo.client, "user", "tip")).toBe(false);
    expect(await canCallClaude(real.client, "user", "tip")).toBe(true);
  });

  it("records no clips for the demo", async () => {
    const demo = fakeClient({ households: { data: { is_demo: true } } });
    const sentence = {
      id: "s1",
      sentence: "A laconic reply.",
      audio_path: null,
    };
    expect(await recordWeekAudio(demo.client, "week", VOICE)).toEqual({
      made: 0,
      failed: 0,
    });
    expect(await recordSentenceAudio(demo.client, [sentence], VOICE)).toEqual({
      made: 0,
      failed: 0,
    });
    // Only the flag was read: no week words, no uploads.
    expect(demo.from.mock.calls).toEqual([["households"], ["households"]]);
  });
});
