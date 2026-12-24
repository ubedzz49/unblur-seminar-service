import { describe, expect, it } from "vitest";
import { InMemorySeminarsRepository } from "./repository.js";

const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function seed(repo: InMemorySeminarsRepository, title: string, scheduledAt: string, status?: "live" | "completed" | "cancelled") {
  const s = await repo.create({
    hostUserId: "host-1",
    title,
    description: null,
    expertiseTypeId: null,
    expertiseLevelId: null,
    topics: [],
    scheduledAt,
    durationMins: 60,
    entryFeeCents: 500,
  });
  if (status) await repo.update(s.id, { status });
}

describe("InMemorySeminarsRepository.list upcoming", () => {
  it("keeps seminars still open to join, including one live right now, and drops finished ones", async () => {
    const repo = new InMemorySeminarsRepository();
    await seed(repo, "later", minutesFromNow(60));
    await seed(repo, "live now", minutesFromNow(-10), "live");
    await seed(repo, "completed early", minutesFromNow(60), "completed");
    await seed(repo, "cancelled", minutesFromNow(60), "cancelled");
    await seed(repo, "already over", minutesFromNow(-120));

    const titles = (await repo.list({ upcoming: true })).map((s) => s.title);
    expect(titles).toEqual(["live now", "later"]);
  });
});
