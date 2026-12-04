import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";
import {
  formatDay,
  HOUSEHOLD_TIME_ZONE,
  todayIn,
  weekStart,
} from "@/lib/week/dates";
import { pendingTests, testDay } from "@/lib/week/pending-tests";

import { LastTestCard } from "./last-test-card";

const weeksSchema = z.array(
  z
    .object({ id: z.string(), starts_on: z.string() })
    .transform((w) => ({ id: w.id, startsOn: w.starts_on })),
);
const takenSchema = z.array(z.object({ week_id: z.string() }));

// Every test the signed-in person can take now: today's on a Sunday, plus
// any missed ones as make-ups. When none are waiting, the last test taken.
export async function PendingTestsBanner() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const userId = auth?.claims.sub;
  if (!userId) return null;

  // RLS limits weeks to the household and sessions to what members can see.
  const today = todayIn(HOUSEHOLD_TIME_ZONE);
  const [{ data: weeks }, { data: taken }] = await Promise.all([
    supabase
      .from("weeks")
      .select("id, starts_on")
      .lte("starts_on", weekStart(today)),
    supabase
      .from("sessions")
      .select("week_id")
      .eq("profile_id", userId)
      .eq("kind", "test"),
  ]);
  const pending = pendingTests(
    weeksSchema.parse(weeks ?? []),
    new Set(takenSchema.parse(taken ?? []).map((s) => s.week_id)),
    today,
  );
  if (pending.length === 0) return <LastTestCard userId={userId} />;
  const todays = pending.find((week) => testDay(week.startsOn) === today);
  const missed = pending.filter((week) => week !== todays);

  return (
    <section
      aria-label="Tests to take"
      className="w-full rounded-lg border border-primary/40 bg-primary/5 p-4 text-left"
    >
      <h2 className="font-semibold">
        {pending.length === 1
          ? "A test is waiting for you"
          : `${pending.length} tests are waiting for you`}
      </h2>
      {todays && (
        <ul className="mt-3">
          <TestRow startsOn={todays.startsOn} label="Today's test" />
        </ul>
      )}
      {missed.length === 1 && (
        <ul className="mt-3">
          {missed.map((week) => (
            <MissedRow key={week.id} startsOn={week.startsOn} />
          ))}
        </ul>
      )}
      {/* Two or more make-ups fold into one closed row, so they don't push
          today's drill down the page. No buttons sit in the <summary>, so
          a native <details> is enough. */}
      {missed.length > 1 && (
        <details className="group mt-3">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            {missed.length} missed tests
            <ChevronDown
              aria-hidden
              className="size-5 text-muted-foreground group-open:rotate-180 motion-safe:transition-transform"
            />
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {missed.map((week) => (
              <MissedRow key={week.id} startsOn={week.startsOn} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function MissedRow({ startsOn }: { startsOn: string }) {
  return (
    <TestRow
      startsOn={startsOn}
      label={`Missed test from ${formatDay(testDay(startsOn))}`}
    />
  );
}

function TestRow({ startsOn, label }: { startsOn: string; label: string }) {
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="text-sm">{label}</span>
      <Button asChild size="sm">
        <Link href={`/test/${startsOn}`}>Take it</Link>
      </Button>
    </li>
  );
}
