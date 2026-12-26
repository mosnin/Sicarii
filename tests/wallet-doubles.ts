// Unit tests can observe admission and settlement order independently of
// Prisma. The live row-lock and recovery cases run in sales-wallet.test.ts.
export function fakeCredits(
  ensure: (...args: unknown[]) => Promise<unknown>,
  spend: (...args: unknown[]) => Promise<unknown>,
) {
  return {
    ensureCredits: ensure,
    spendCredits: spend,
    withCredits: async <T>(
      userId: string,
      action: string,
      run: (pay: (...options: unknown[]) => Promise<unknown>) => Promise<T>,
    ) => {
      await ensure(userId, action);
      return run((...options) => spend(userId, action, ...options));
    },
  };
}
