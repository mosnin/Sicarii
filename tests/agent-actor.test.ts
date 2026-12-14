import { describe, expect, it } from "vitest";
import { agentOrbSeed } from "@/lib/agent-actor";

describe("agentOrbSeed", () => {
  const keys = new Set(["key-1"]);

  it("seeds an Admetos agent by its agt_ id", () => {
    expect(agentOrbSeed("admetos:agt_abc12345", keys)).toBe("agt_abc12345");
  });

  it("seeds an agent key by its key id", () => {
    expect(agentOrbSeed("key-1", keys)).toBe("key-1");
  });

  it("never gives a person an orb", () => {
    expect(agentOrbSeed("user-1", keys)).toBeNull();
    expect(agentOrbSeed(null, keys)).toBeNull();
  });
});
