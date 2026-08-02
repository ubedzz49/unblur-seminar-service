export interface RoomInfo {
  providerRoomId: string;
  joinUrl: string;
  expiresAt: string;
}

export interface MeetingClient {
  createRoom(referenceId: string, durationMins: number): Promise<RoomInfo>;
  endRoom(providerRoomId: string): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 2000;

export class HttpMeetingClient implements MeetingClient {
  constructor(
    private readonly baseUrl: string = process.env.MEETING_SERVICE_URL ?? "",
    private readonly internalToken: string = process.env.INTERNAL_SERVICE_TOKEN ?? "",
  ) {}

  async createRoom(referenceId: string, durationMins: number): Promise<RoomInfo> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL("/internal/rooms", this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify({ type: "seminar", referenceId, durationMins }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`meeting service returned ${res.status} creating room`);
      return (await res.json()) as RoomInfo;
    } finally {
      clearTimeout(timeout);
    }
  }

  async endRoom(providerRoomId: string): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL(`/internal/rooms/${providerRoomId}/end`, this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify({}),
        signal: controller.signal,
      });
      if (!res.ok) {
        // degrade gracefully, same rule as every other caller of endRoom in this project
        return;
      }
    } catch {
      // ignore -- teardown failure shouldn't block anything
    } finally {
      clearTimeout(timeout);
    }
  }
}

// test-only
export class FakeMeetingClient implements MeetingClient {
  public createCalls: { referenceId: string; durationMins: number }[] = [];
  public endCalls: string[] = [];
  private nextId = 1;

  async createRoom(referenceId: string, durationMins: number): Promise<RoomInfo> {
    this.createCalls.push({ referenceId, durationMins });
    const id = `fake-room-${this.nextId++}`;
    return { providerRoomId: id, joinUrl: `https://meet.fake/${id}`, expiresAt: new Date(Date.now() + durationMins * 60000).toISOString() };
  }

  async endRoom(providerRoomId: string): Promise<void> {
    this.endCalls.push(providerRoomId);
  }
}

// test-only
export class ThrowingCreateMeetingClient implements MeetingClient {
  async createRoom(): Promise<RoomInfo> {
    throw new Error("meeting service unreachable");
  }
  async endRoom(): Promise<void> {}
}
