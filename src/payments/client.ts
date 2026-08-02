export interface CollectPaymentInput {
  userId: string;
  amountCents: number;
  type: "seminar_entry";
  referenceType: "seminar_registration";
  referenceId: string;
  recipientUserId: string;
}

export interface PaymentClient {
  collectPayment(input: CollectPaymentInput): Promise<{ paymentId: string }>;
  refundPayment(paymentId: string): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 2000;

export class HttpPaymentClient implements PaymentClient {
  constructor(
    private readonly baseUrl: string = process.env.PAYMENT_SERVICE_URL ?? "",
    private readonly internalToken: string = process.env.INTERNAL_SERVICE_TOKEN ?? "",
  ) {}

  async collectPayment(input: CollectPaymentInput): Promise<{ paymentId: string }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL("/internal/payments/collect", this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`payment service returned ${res.status} collecting payment`);
      return (await res.json()) as { paymentId: string };
    } finally {
      clearTimeout(timeout);
    }
  }

  async refundPayment(paymentId: string): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = new URL(`/internal/payments/${paymentId}/refund`, this.baseUrl);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Service-Token": this.internalToken },
        body: JSON.stringify({}),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`payment service returned ${res.status} refunding payment`);
    } finally {
      clearTimeout(timeout);
    }
  }
}

// test-only
export class FakePaymentClient implements PaymentClient {
  public collectCalls: CollectPaymentInput[] = [];
  public refundCalls: string[] = [];
  private nextId = 1;

  async collectPayment(input: CollectPaymentInput): Promise<{ paymentId: string }> {
    this.collectCalls.push(input);
    return { paymentId: `fake-payment-${this.nextId++}` };
  }

  async refundPayment(paymentId: string): Promise<void> {
    this.refundCalls.push(paymentId);
  }
}

// test-only
export class ThrowingPaymentClient implements PaymentClient {
  async collectPayment(): Promise<{ paymentId: string }> {
    throw new Error("payment service unreachable");
  }
  async refundPayment(): Promise<void> {
    throw new Error("payment service unreachable");
  }
}
