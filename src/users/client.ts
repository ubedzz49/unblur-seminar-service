export interface Eligibility {
  canHostSeminar: boolean;
}

export interface UserClient {
  getEligibility(userId: string): Promise<Eligibility>;
  getAiNotesEnabledUserIds(userIds: string[]): Promise<string[]>;
  incrementMinutesListener(userId: string, minutes: number): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 2000;

export class HttpUserClient implements UserClient {
  constructor(
    private readonly baseUrl: string = process.env.USER_SERVICE_URL ?? "",
    private readonly internalToken: string = process.env.INTERNAL_SERVICE_TOKEN ?? "",
  ) {}

  async getEligibility(userId: string): Promise<Eligibility> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      // GET /users/me/stats requires the caller's own JWT, which this service never sees (the
      // gateway only forwards X-User-Id) -- uses the internal-token eligibility lookup added
      // specifically for Seminar/GD Service instead.
      const url = new URL(`/internal/users/${userId}/eligibility`, this.baseUrl);
      const res = await fetch(url, {
        headers: { "X-Internal-Service-Token": this.internalToken },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`user service returned ${res.status} fetching eligibility`);
      }
      return (await res.json()) as Eligibility;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getAiNotesEnabledUserIds(userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL("/internal/users/bulk", this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Internal-Service-Token": this.internalToken,
        },
        body: JSON.stringify({ userIds }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`user service returned ${res.status} fetching bulk users`);
      }
      const body = (await res.json()) as { users: { id: string; aiNotesAndTranscriptsEnabled: boolean }[] };
      return body.users.filter((u) => u.aiNotesAndTranscriptsEnabled).map((u) => u.id);
    } finally {
      clearTimeout(timeout);
    }
  }

  // attending a seminar counts as listening time (it unlocks group discussions)
  async incrementMinutesListener(userId: string, minutes: number): Promise<void> {
    if (minutes <= 0) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL(`/internal/users/${userId}/stats/increment-minutes-listener`, this.baseUrl);
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify({ minutes: Math.round(minutes) }),
        signal: controller.signal,
      });
    } catch {
      // a missed credit shouldn't block completing the seminar
    } finally {
      clearTimeout(timeout);
    }
  }
}

// test-only
export class FakeUserClient implements UserClient {
  public minutesListenerCalls: { userId: string; minutes: number }[] = [];

  async incrementMinutesListener(userId: string, minutes: number): Promise<void> {
    this.minutesListenerCalls.push({ userId, minutes });
  }

  public eligibilityByUser = new Map<string, Eligibility>();
  public aiNotesEnabledUserIds = new Set<string>();

  async getEligibility(userId: string): Promise<Eligibility> {
    return this.eligibilityByUser.get(userId) ?? { canHostSeminar: false };
  }

  async getAiNotesEnabledUserIds(userIds: string[]): Promise<string[]> {
    return userIds.filter((id) => this.aiNotesEnabledUserIds.has(id));
  }
}
