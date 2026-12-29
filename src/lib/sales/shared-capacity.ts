// One unit is one possible first contact. Model a bipartite flow from
// requests to eligible mailboxes. Assign one integer unit at a time to
// the lowest filled proportion, using an augmenting path when necessary.
// A failed augment cannot become feasible as other quotas only increase.
// No plan or sender is mutated. Inputs are validated and bounded upstream.
export type Demand = { id: string; target: number; mailboxIds: readonly string[] };
export type Supply = { id: string; room: number };
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function shareCapacity(requests: readonly Demand[], senders: readonly Supply[], workspace: number) {
  if (
    !Number.isSafeInteger(workspace) ||
    workspace < 0 ||
    requests.length > 64 ||
    requests.some(
      (d) => !Number.isInteger(d.target) || d.target < 0 || d.target > 500 || d.mailboxIds.length > 32,
    ) ||
    new Set(requests.map((d) => d.id)).size !== requests.length ||
    senders.some((s) => !Number.isSafeInteger(s.room) || s.room < 0) ||
    new Set(senders.map((s) => s.id)).size !== senders.length
  )
    throw new RangeError("Check capacity inputs.");
  const demand = [...requests].sort(byId);
  const supply = [...senders].filter((m) => m.room > 0).sort(byId);
  const byBox = new Map(supply.map((m, i) => [m.id, i]));
  const choices = demand.map((r) =>
    [...new Set(r.mailboxIds)]
      .map((key) => byBox.get(key))
      .filter((i): i is number => i !== undefined)
      .sort((a, b) => a - b),
  );
  const left = supply.map((m) => m.room);
  const used = supply.map(() => new Map<number, number>());
  const filled = demand.map(() => 0);
  const blocked = new Set<number>();
  let total = 0;

  // Recover a path by alternating mailbox and request predecessors.
  // A displaced unit always receives a replacement before it is moved.
  const parentRequest = new Int32Array(demand.length);
  const parentBox = new Int32Array(supply.length);
  function add(start: number) {
    const queue = [start];
    parentRequest.fill(-1);
    parentBox.fill(-1);
    parentRequest[start] = -2;
    for (let i = 0; i < queue.length; i++) {
      const owner = queue[i];
      for (const k of choices[owner]) {
        if (parentBox[k] !== -1) continue;
        parentBox[k] = owner;
        if (left[k] > 0) {
          left[k]--;
          let box = k;
          for (;;) {
            const request = parentBox[box];
            const previous = parentRequest[request];
            used[box].set(request, (used[box].get(request) ?? 0) + 1);
            if (previous === -2) return true;
            const n = used[previous].get(request)!;
            if (n === 1) used[previous].delete(request);
            else used[previous].set(request, n - 1);
            box = previous;
          }
        }
        for (const occupant of used[k].keys()) {
          if (parentRequest[occupant] === -1) {
            parentRequest[occupant] = k;
            queue.push(occupant);
          }
        }
      }
    }
    for (const full of queue) blocked.add(full);
    return false;
  }
  while (total < workspace) {
    let pick = -1;
    for (let i = 0; i < demand.length; i++) {
      if (filled[i] >= demand[i].target || blocked.has(i)) continue;
      if (pick === -1) {
        pick = i;
        continue;
      }
      // Compare ratios using integer products. On ties favor the larger
      // next gain, then the stable id, independent of input ordering.
      const delta = filled[i] * demand[pick].target - filled[pick] * demand[i].target;
      if (delta < 0 || (delta === 0 && demand[i].target < demand[pick].target)) pick = i;
    }
    if (pick === -1) break;
    if (add(pick)) {
      total++;
      filled[pick]++;
    }
  }

  const rows = demand.map(({ id, target }, i) => {
    const assignment = choices[i].flatMap((k) =>
      used[k].has(i) ? [{ mailboxId: supply[k].id, count: used[k].get(i)! }] : [],
    );
    const alone = Math.min(
      target,
      workspace,
      choices[i].reduce((sum, k) => sum + supply[k].room, 0),
    );
    return { id, target, alone, allocated: filled[i], gap: target - filled[i], assignment };
  });
  const target = rows.reduce((s, r) => s + r.target, 0);
  return {
    target,
    allocated: total,
    gap: target - total,
    workspace,
    overlap: rows.reduce((s, r) => s + r.alone, 0) - total,
    rows,
  };
}
