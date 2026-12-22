import type { SupabaseClient } from "@supabase/supabase-js";

// Whether the signed-in person's household is the guest demo, or null when
// that can't be read. Row-level security returns only the caller's own
// household. Paid calls treat null like a demo, so an outage can't lift the
// guard.
export async function isDemoHousehold(
  supabase: SupabaseClient,
): Promise<boolean | null> {
  const { data, error } = await supabase
    .from("households")
    .select("is_demo")
    .maybeSingle();
  if (error) return null;
  const flag: unknown = data?.is_demo;
  return typeof flag === "boolean" ? flag : null;
}

// Whether paid APIs (Claude, ElevenLabs) may be called for this household.
export async function maySpend(supabase: SupabaseClient): Promise<boolean> {
  return (await isDemoHousehold(supabase)) === false;
}
