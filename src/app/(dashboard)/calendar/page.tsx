import { CalendarView } from "@/components/outreach/calendar-view";

export const dynamic = "force-dynamic";

// The grid reads in the browser's local time, so the feed is fetched client
// side (GET /api/meetings?from=&to=) for the range the person is looking at.
export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ view?: string; date?: string }> }) {
  const { view, date } = await searchParams;
  return (
    <>
      <h1 className="sr-only">Calendar</h1>
      <CalendarView initialView={view === "month" ? "month" : "week"} initialDate={date ?? null} />
    </>
  );
}
