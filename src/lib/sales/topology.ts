import { OpError } from "@/lib/op-error";

export type Vertex = { id: string; parents: readonly string[] };

export function topology<T extends Vertex>(items: readonly T[]) {
  const vertices = new Map(items.map((v) => [v.id, v]));
  if (vertices.size !== items.length) throw new OpError("Duplicate task keys.");
  const followers = new Map(items.map((v) => [v.id, [] as T[]]));
  const degree = new Map<string, number>();
  const order: T[] = [];
  for (const v of items) {
    if (new Set(v.parents).size !== v.parents.length)
      throw new OpError("A prerequisite is listed more than once.");
    degree.set(v.id, v.parents.length);
    if (!v.parents.length) order.push(v);
    for (const parent of v.parents) {
      const children = followers.get(parent);
      if (!children) throw new OpError("Prerequisite not found in this project.", 409);
      children.push(v);
    }
  }
  // Kahn's algorithm. An append-only array avoids a recursive stack and O(n) shifts.
  for (let i = 0; i < order.length; i++) {
    for (const child of followers.get(order[i].id)!) {
      const count = degree.get(child.id)! - 1;
      degree.set(child.id, count);
      if (!count) order.push(child);
    }
  }
  if (order.length !== items.length) throw new OpError("Task dependencies must not form a cycle.", 409);
  return { vertices, order, followers };
}

export type OpenTask = Vertex & {
  estimateSeconds: number | null;
  dueAt: Date | null;
  state: string;
};

// A small binary heap keeps both the available work and the next completion
// ordered. Re-sorting every queue on every step is quadratic on wide projects.
class MinHeap<T> {
  private values: T[] = [];
  constructor(private readonly compare: (a: T, b: T) => number) {}
  get length() {
    return this.values.length;
  }
  get first() {
    return this.values[0];
  }
  push(value: T) {
    let i = this.values.length;
    while (i) {
      const parent = (i - 1) >> 1;
      if (this.compare(this.values[parent], value) <= 0) break;
      this.values[i] = this.values[parent];
      i = parent;
    }
    this.values[i] = value;
  }
  pop() {
    const value = this.values[0],
      last = this.values.pop()!;
    if (this.values.length) {
      let i = 0;
      while (true) {
        let j = i * 2 + 1;
        if (j >= this.values.length) break;
        if (j + 1 < this.values.length && this.compare(this.values[j + 1], this.values[j]) < 0) j++;
        if (this.compare(last, this.values[j]) <= 0) break;
        this.values[i] = this.values[j];
        i = j;
      }
      this.values[i] = last;
    }
    return value;
  }
}

// The plan assumes all unfinished work is available at full duration once
// its parents finish. A hold or pause makes every timing hypothetical.
export function planWork(items: readonly OpenTask[], slots: number, now: Date) {
  if (!Number.isInteger(slots) || slots < 1 || slots > 64) throw new OpError("Use 1 to 64 slots.");
  const { order, followers } = topology(items);
  const estimated = order.filter((t) => t.estimateSeconds !== null).length;
  const timed = estimated === order.length && estimated > 0;
  const weight = (t: OpenTask) => (timed ? t.estimateSeconds! : 1);
  const finish = new Map<string, number>(),
    previous = new Map<string, string>();
  let critical = 0,
    total = 0,
    last: string | undefined,
    impossibleDeadlines = 0,
    overdue = 0,
    holds = 0,
    inFlight = 0;
  const blocked = new Set<string>();
  for (const t of order) {
    if (
      t.estimateSeconds !== null &&
      (!Number.isSafeInteger(t.estimateSeconds) || t.estimateSeconds < 1 || t.estimateSeconds > 86400)
    )
      throw new OpError("Invalid task estimate.");
    let start = 0;
    if (t.state === "held") {
      blocked.add(t.id);
      holds++;
    }
    if (t.state === "leased") inFlight++;
    for (const p of t.parents) {
      if (blocked.has(p)) blocked.add(t.id);
      if (finish.get(p)! > start) {
        start = finish.get(p)!;
        previous.set(t.id, p);
      }
    }
    const end = start + weight(t);
    total += weight(t);
    finish.set(t.id, end);
    if (end > critical) {
      critical = end;
      last = t.id;
    }
    if (t.dueAt) {
      const left = t.dueAt.getTime() - now.getTime();
      if (left < 0) overdue++;
      if (timed && end * 1000 > left) impossibleDeadlines++;
    }
  }
  const path: string[] = [];
  while (last !== undefined) {
    path.push(last);
    last = previous.get(last);
  }
  path.reverse();
  const tail = new Map<string, number>();
  for (let i = order.length - 1; i >= 0; i--) {
    const t = order[i];
    let downstream = 0;
    for (const v of followers.get(t.id)!) downstream = Math.max(downstream, tail.get(v.id)!);
    tail.set(t.id, weight(t) + downstream);
  }
  const rank = new Map(order.map((v, i) => [v.id, i]));
  const schedule = (capacity: number) => {
    // Constructive upper bound using longest remaining chain first. Ties
    // follow stable input order. Release all simultaneous completions first.
    const available = new MinHeap<OpenTask>(
      (a, b) => tail.get(b.id)! - tail.get(a.id)! || rank.get(a.id)! - rank.get(b.id)!,
    );
    const busy = new MinHeap<{ end: number; id: string }>((a, b) => a.end - b.end);
    const needs = new Map(order.map((t) => [t.id, t.parents.length]));
    for (const t of order) if (!t.parents.length) available.push(t);
    let time = 0;
    while (available.length || busy.length) {
      while (available.length && busy.length < capacity) {
        const t = available.pop();
        busy.push({ end: time + weight(t), id: t.id });
      }
      time = busy.first.end;
      while (busy.length && busy.first.end === time) {
        for (const child of followers.get(busy.pop().id)!) {
          const remaining = needs.get(child.id)! - 1;
          needs.set(child.id, remaining);
          if (!remaining) available.push(child);
        }
      }
    }
    return { slots: capacity, lower: Math.max(critical, Math.ceil(total / capacity)), schedule: time };
  };
  const options = [...new Set([1, Math.max(1, Math.floor(slots / 2)), slots, Math.min(slots * 2, 64), 64])]
    .sort((a, b) => a - b)
    .map(schedule);
  return {
    open: order.length,
    estimated,
    unit: timed ? ("seconds" as const) : ("steps" as const),
    total,
    critical,
    path: path.slice(0, 12),
    pathLength: path.length,
    holds,
    blocked: blocked.size - holds,
    inFlight,
    overdue,
    impossibleDeadlines: timed ? impossibleDeadlines : null,
    options,
  };
}
