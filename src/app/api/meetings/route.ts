import { z } from "zod";
import { humanRoute, body, query } from "@/lib/channels/route";
import { calendarFeed, parseRange, recordMeeting } from "@/lib/channels/meetings";

// GET /api/meetings?from=&to= - the calendar feed: { meetings, scheduledSends }.
// Range defaults to a week back plus five weeks ahead; at most 62 days.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/meetings", { bucket: "meetings-read", limit: 120 }, async (user) =>
    calendarFeed(user.id, parseRange(q.get("from"), q.get("to"))),
  );
}

const createSchema = z.object({
  title: z.string().trim().min(1).max(300),
  startsAt: z.string().min(1),
  endsAt: z.string().nullable().optional(),
  contactId: z.string().nullable().optional(),
  notes: z.string().max(10000).nullable().optional(),
});

// POST /api/meetings - record a meeting. Raises meeting.booked, stops the
// contact's sequences, moves their pipeline entries forward.
export async function POST(req: Request) {
  return humanRoute("POST /api/meetings", { bucket: "meetings-write", limit: 30 }, async (user) =>
    recordMeeting(user.id, { ...(await body(req, createSchema)), source: "manual" }),
  );
}
