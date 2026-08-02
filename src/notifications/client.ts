export interface NotifyInput {
  userId: string;
  type: string;
  referenceType: string;
  referenceId: string;
  title: string;
  body?: string;
}

export interface NotificationClient {
  notify(input: NotifyInput): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 2000;

export class HttpNotificationClient implements NotificationClient {
  constructor(
    private readonly baseUrl: string = process.env.NOTIFICATION_SERVICE_URL ?? "",
    private readonly internalToken: string = process.env.INTERNAL_SERVICE_TOKEN ?? "",
  ) {}

  async notify(input: NotifyInput): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL("/internal/notifications", this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      void res;
    } catch {
      // never blocks the caller, same rule as every other notification call site
    } finally {
      clearTimeout(timeout);
    }
  }
}

// test-only
export class FakeNotificationClient implements NotificationClient {
  public calls: NotifyInput[] = [];
  async notify(input: NotifyInput): Promise<void> {
    this.calls.push(input);
  }
}
