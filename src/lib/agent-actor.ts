/**
 * Which activity actors are agents, and the seed their orb is drawn from.
 *
 * An Activity's actorId is an agent's ApiKey.id, `admetos:<agt_ id>` for an
 * Admetos agent, or a person's users.id. Only agents get an orb; a person never
 * does. The seed is the Admetos agent id when there is one, so the same agent
 * looks the same in every Admetos product, else the key id.
 */
export function agentOrbSeed(actorId: string | null, agentKeyIds: ReadonlySet<string>): string | null {
  if (!actorId) return null;
  if (actorId.startsWith("admetos:agt_")) return actorId.slice("admetos:".length);
  return agentKeyIds.has(actorId) ? actorId : null;
}
