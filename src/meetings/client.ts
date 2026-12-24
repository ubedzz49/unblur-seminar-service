export interface RoomInfo {
  providerRoomId: string;
  joinUrl: string;
  expiresAt: string;
}

export interface MeetingClient {
  createRoom(referenceId: string, durationMins: number): Promise<RoomInfo>;
  endRoom(providerRoomId: string): Promise<void>;
  // a join link for one user, so every attendee has their own identity in the room (LiveKit
  // drops an earlier connection that reuses an identity, and attendance is per identity)
  mintJoinToken(providerRoomId: string, joinUrl: string, userId: string, expiresAt: string): Promise<string>;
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

  async mintJoinToken(providerRoomId: string, joinUrl: string, userId: string, expiresAt: string): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL(`/internal/rooms/${providerRoomId}/tokens`, this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify({ userId, joinUrl, expiresAt }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`meeting service returned ${res.status} minting join token`);
      return ((await res.json()) as { joinUrl: string }).joinUrl;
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

  public mintCalls: { providerRoomId: string; userId: string }[] = [];
  public failMint = false;

  async mintJoinToken(providerRoomId: string, joinUrl: string, userId: string): Promise<string> {
    if (this.failMint) throw new Error("meeting service unreachable");
    this.mintCalls.push({ providerRoomId, userId });
    return `${joinUrl}?t=fake-token-${userId}`;
  }
}

// test-only
export class ThrowingCreateMeetingClient implements MeetingClient {
  async createRoom(): Promise<RoomInfo> {
    throw new Error("meeting service unreachable");
  }
  async endRoom(): Promise<void> {}
  async mintJoinToken(_providerRoomId: string, joinUrl: string): Promise<string> {
    return joinUrl;
  }
}
