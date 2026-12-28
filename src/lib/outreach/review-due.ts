import { autopilotApprovePending } from "./outbox-operations";
import { bounded, waves } from "./rotation";

// The cursor selects potential work. The authorized admin, original mandate
// and pending revision are checked again inside the approval transaction.
export async function reviewDue(options: { tenantLimit?: number; budgetMs?: number } = {}) {
  const until = performance.now() + bounded(options.budgetMs, 20000, 210000);
  let autoApproved = 0;
  let autoHeld = 0;
  const summary = await waves(
    "approval",
    bounded(options.tenantLimit, 500, 500),
    new Date(),
    async (userId) => {
      const { approved, held } = await autopilotApprovePending(userId);
      autoApproved += approved;
      autoHeld += held;
    },
    until,
  );
  if (summary.errors)
    console.error(JSON.stringify({ event: "sales.approval.deferred", errors: summary.errors }));
  return { autoApproved, autoHeld, ...summary };
}
