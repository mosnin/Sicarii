import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";

const limit = 200;
const query = z
  .object({
    kind: z.enum(["campaign", "mailbox"]),
    term: z.string().trim().max(96).default(""),
    selected: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  })
  .strict();

type Row = { id: string; label: string };
export type Choices = { items: Row[]; more: boolean };
export async function choices(userId: string, input: unknown): Promise<Choices> {
  const data = query.safeParse(input);
  if (!data.success) throw new OpError("Check the search and selection.");
  const { kind, term, selected } = data.data;
  const filter = term
    ? { contains: term.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const }
    : undefined;
  // Keep a deep-linked selection even if it falls outside the latest page.
  const orderBy = [{ createdAt: "desc" as const }, { id: "asc" as const }];
  async function list(id?: string): Promise<Row[]> {
    const take = id ? 1 : limit + 1;
    if (kind === "campaign") {
      const records = await prisma.campaign.findMany({
        where: { userId, ...(id ? { id } : filter ? { OR: [{ name: filter }, { id: term }] } : {}) },
        orderBy,
        take,
        select: { id: true, name: true },
      });
      return records.map(({ id, name }) => ({ id, label: name }));
    }
    const records = await prisma.mailbox.findMany({
      where: { userId, ...(id ? { id } : filter ? { OR: [{ email: filter }, { id: term }] } : {}) },
      orderBy,
      take,
      select: { id: true, email: true },
    });
    return records.map(({ id, email }) => ({ id, label: email }));
  }
  const rows = await list();
  const items = rows.slice(0, limit);
  if (selected && !items.some((r) => r.id === selected)) items.push(...(await list(selected)));
  return { items, more: rows.length > limit };
}
