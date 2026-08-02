export interface TriggerInput {
  referenceType: "seminar";
  referenceId: string;
  participantUserIds: string[];
  providerRoomId?: string;
}

export interface AiNotesClient {
  trigger(input: TriggerInput): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 2000;

export class HttpAiNotesClient implements AiNotesClient {
  constructor(
    private readonly baseUrl: string = process.env.AI_NOTES_SERVICE_URL ?? "",
    private readonly internalToken: string = process.env.INTERNAL_SERVICE_TOKEN ?? "",
  ) {}

  async trigger(input: TriggerInput): Promise<void> {
    if (!this.baseUrl) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL("/internal/ai-notes/trigger", this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      void res;
    } catch {
      // fire-and-forget, same as resolution-service's booking-completion trigger
    } finally {
      clearTimeout(timeout);
    }
  }
}

// test-only
export class FakeAiNotesClient implements AiNotesClient {
  public calls: TriggerInput[] = [];
  async trigger(input: TriggerInput): Promise<void> {
    this.calls.push(input);
  }
}
