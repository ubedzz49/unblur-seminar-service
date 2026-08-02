export interface Eligibility {
  canHostSeminar: boolean;
}

export interface UserClient {
  getEligibility(userId: string): Promise<Eligibility>;
  getAiNotesEnabledUserIds(userIds: string[]): Promise<string[]>;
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
      const url = new URL("/users/me/stats", this.baseUrl);
      const res = await fetch(url, {
        headers: { "x-user-id": userId },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`user service returned ${res.status} fetching stats`);
      }
      const body = (await res.json()) as { eligibility: Eligibility };
      return body.eligibility;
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
}

// test-only
export class FakeUserClient implements UserClient {
  public eligibilityByUser = new Map<string, Eligibility>();
  public aiNotesEnabledUserIds = new Set<string>();

  async getEligibility(userId: string): Promise<Eligibility> {
    return this.eligibilityByUser.get(userId) ?? { canHostSeminar: false };
  }

  async getAiNotesEnabledUserIds(userIds: string[]): Promise<string[]> {
    return userIds.filter((id) => this.aiNotesEnabledUserIds.has(id));
  }
}
