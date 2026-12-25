import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { InMemorySeminarsRepository } from "./seminars/repository.js";
import { FakeUserClient } from "./users/client.js";
import { FakePaymentClient } from "./payments/client.js";
import { FakeMeetingClient } from "./meetings/client.js";
import { FakeNotificationClient } from "./notifications/client.js";
import { FakeAiNotesClient } from "./ainotes/client.js";
import { FakeAuditLogClient } from "./admin/audit-log-client.js";
import { clock } from "./clock.js";

const TOKEN = "test-internal-token";

function build() {
  const seminarsRepository = new InMemorySeminarsRepository();
  const userClient = new FakeUserClient();
  const paymentClient = new FakePaymentClient();
  const meetingClient = new FakeMeetingClient();
  const notificationClient = new FakeNotificationClient();
  const aiNotesClient = new FakeAiNotesClient();
  const auditLogClient = new FakeAuditLogClient();
  const app = buildApp(seminarsRepository, userClient, paymentClient, meetingClient, notificationClient, aiNotesClient, TOKEN, auditLogClient);
  return { app, seminarsRepository, userClient, paymentClient, meetingClient, notificationClient, aiNotesClient, auditLogClient };
}

async function createSeminar(app: FastifyInstance, hostUserId: string, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/seminars",
    headers: { "x-user-id": hostUserId },
    payload: {
      title: "Intro to Algebra",
      scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
      durationMins: 60,
      entryFeeCents: 5000,
      ...overrides,
    },
  });
}

describe("GET /seminars/eligibility", () => {
  it("returns the eligibility from user service", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const res = await app.inject({ method: "GET", url: "/seminars/eligibility", headers: { "x-user-id": "host-1" } });
    expect(res.json()).toEqual({ canHostSeminar: true });
  });
});

describe("POST /seminars", () => {
  it("blocks creation when the host isn't eligible", async () => {
    const { app } = build();
    const res = await createSeminar(app, "host-1");
    expect(res.statusCode).toBe(403);
  });

  it("creates a seminar when eligible", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const res = await createSeminar(app, "host-1");
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("scheduled");
  });

  it("rejects a missing title", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const res = await createSeminar(app, "host-1", { title: "" });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /seminars/:id/register", () => {
  it("creates a registration and collects payment", async () => {
    const { app, userClient, paymentClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    const res = await app.inject({
      method: "POST",
      url: `/seminars/${seminarId}/register`,
      headers: { "x-user-id": "attendee-1" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().paymentId).toBeTruthy();
    expect(paymentClient.collectCalls).toHaveLength(1);
    expect(paymentClient.collectCalls[0].recipientUserId).toBe("host-1");
  });

  it("is idempotent per user", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    await app.inject({ method: "POST", url: `/seminars/${seminarId}/register`, headers: { "x-user-id": "attendee-1" } });
    const second = await app.inject({ method: "POST", url: `/seminars/${seminarId}/register`, headers: { "x-user-id": "attendee-1" } });
    expect(second.statusCode).toBe(200);
  });

  it("blocks the host from registering to their own seminar", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    const res = await app.inject({ method: "POST", url: `/seminars/${seminarId}/register`, headers: { "x-user-id": "host-1" } });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET /seminars/:id", () => {
  it("tells the caller whether they are registered", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const seminarId = (await createSeminar(app, "host-1")).json().id;
    await app.inject({ method: "POST", url: `/seminars/${seminarId}/register`, headers: { "x-user-id": "attendee-1" } });

    const mine = await app.inject({ method: "GET", url: `/seminars/${seminarId}`, headers: { "x-user-id": "attendee-1" } });
    const other = await app.inject({ method: "GET", url: `/seminars/${seminarId}`, headers: { "x-user-id": "someone-else" } });
    expect(mine.json().viewerRegistered).toBe(true);
    expect(other.json().viewerRegistered).toBe(false);
  });
});

describe("GET /seminars/:id/join-url", () => {
  it("403s for a non-registered, non-host user", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    const res = await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "stranger" } });
    expect(res.statusCode).toBe(403);
  });

  it("creates the room lazily on first access and stores join_url", async () => {
    const { app, userClient, meetingClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    const res = await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().joinUrl).toContain("fake-room");
    expect(meetingClient.createCalls).toHaveLength(1);
  });

  it("gives each caller their own link to the one room", async () => {
    const { app, userClient, meetingClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const seminarId = (await createSeminar(app, "host-1")).json().id;

    const first = await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });
    const again = await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });

    expect(first.json().joinUrl).toContain("fake-token-host-1");
    expect(again.json().joinUrl).toBe(first.json().joinUrl);
    expect(meetingClient.createCalls).toHaveLength(1);
    expect(meetingClient.mintCalls).toEqual([
      { providerRoomId: "fake-room-1", userId: "host-1" },
      { providerRoomId: "fake-room-1", userId: "host-1" },
    ]);
  });

  it("never puts the room link in the seminar list or detail, only whether a room exists", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const seminarId = (await createSeminar(app, "host-1")).json().id;
    await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });

    const detail = await app.inject({ method: "GET", url: `/seminars/${seminarId}`, headers: { "x-user-id": "stranger" } });
    const list = await app.inject({ method: "GET", url: "/seminars?upcoming=true", headers: { "x-user-id": "stranger" } });

    for (const body of [detail.json(), list.json()[0]]) {
      expect(body).not.toHaveProperty("joinUrl");
      expect(body).not.toHaveProperty("providerRoomId");
      expect(body.hasRoom).toBe(true);
    }
  });

  it("falls back to the shared link when a personal one can't be minted", async () => {
    const { app, userClient, meetingClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const seminarId = (await createSeminar(app, "host-1")).json().id;
    meetingClient.failMint = true;

    const res = await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().joinUrl).toBe("https://meet.fake/fake-room-1");
  });
});

describe("POST /internal/seminars/:id/complete", () => {
  it("rejects without a valid internal token", async () => {
    const { app } = build();
    const res = await app.inject({ method: "POST", url: "/internal/seminars/does-not-exist/complete" });
    expect(res.statusCode).toBe(401);
  });

  it("marks completed, ends the room, and triggers ai notes for enabled participants", async () => {
    const { app, userClient, meetingClient, aiNotesClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    userClient.aiNotesEnabledUserIds.add("host-1");
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });

    const res = await app.inject({
      method: "POST",
      url: `/internal/seminars/${seminarId}/complete`,
      headers: { "x-internal-service-token": TOKEN },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("completed");
    expect(meetingClient.endCalls).toHaveLength(1);
    expect(aiNotesClient.calls).toHaveLength(1);
    expect(aiNotesClient.calls[0].participantUserIds).toContain("host-1");
  });
});

describe("POST /internal/seminars/sweep", () => {
  const realNow = clock.now;
  afterEach(() => {
    clock.now = realNow;
  });

  const sweep = (app: FastifyInstance) =>
    app.inject({ method: "POST", url: "/internal/seminars/sweep", headers: { "x-internal-service-token": TOKEN } });

  it("rejects without a valid internal token", async () => {
    const { app } = build();
    const res = await app.inject({ method: "POST", url: "/internal/seminars/sweep" });
    expect(res.statusCode).toBe(401);
  });

  it("goes live at the start, then completes and credits only those who joined", async () => {
    const { app, userClient, seminarsRepository, aiNotesClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    userClient.aiNotesEnabledUserIds.add("attendee-1");
    const startsAt = Date.now() + 3600_000;
    const seminarId = (await createSeminar(app, "host-1", { scheduledAt: new Date(startsAt).toISOString(), durationMins: 45 })).json().id;
    for (const u of ["attendee-1", "attendee-2"]) {
      await app.inject({ method: "POST", url: `/seminars/${seminarId}/register`, headers: { "x-user-id": u } });
    }

    // nothing happens before the start
    expect((await sweep(app)).json()).toEqual({ started: 0, completed: 0, failed: 0 });
    expect((await seminarsRepository.findById(seminarId))?.status).toBe("scheduled");

    clock.now = () => startsAt + 60_000;
    expect((await sweep(app)).json().started).toBe(1);
    expect((await seminarsRepository.findById(seminarId))?.status).toBe("live");

    // only attendee-1 opens the call
    await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "attendee-1" } });

    clock.now = () => startsAt + 45 * 60_000;
    expect((await sweep(app)).json().completed).toBe(1);
    expect((await seminarsRepository.findById(seminarId))?.status).toBe("completed");
    expect(userClient.minutesListenerCalls).toEqual([{ userId: "attendee-1", minutes: 45 }]);
    expect(aiNotesClient.calls).toHaveLength(1);

    // a second sweep doesn't credit again
    expect((await sweep(app)).json()).toEqual({ started: 0, completed: 0, failed: 0 });
    expect(userClient.minutesListenerCalls).toHaveLength(1);
  });

  it("completes a seminar even if ending the room fails", async () => {
    const { app, userClient, meetingClient, seminarsRepository } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const startsAt = Date.now() + 3600_000;
    const seminarId = (await createSeminar(app, "host-1", { scheduledAt: new Date(startsAt).toISOString() })).json().id;
    await app.inject({ method: "GET", url: `/seminars/${seminarId}/join-url`, headers: { "x-user-id": "host-1" } });
    meetingClient.endRoom = async () => {
      throw new Error("provider down");
    };

    clock.now = () => startsAt + 61 * 60_000;
    expect((await sweep(app)).json().completed).toBe(1);
    expect((await seminarsRepository.findById(seminarId))?.status).toBe("completed");
  });
});

describe("admin cancel", () => {
  it("requires admin role", async () => {
    const { app } = build();
    const res = await app.inject({ method: "POST", url: "/admin/seminars/x/cancel", headers: { "x-user-id": "u1" } });
    expect(res.statusCode).toBe(403);
  });

  it("refunds every registrant, marks cancelled, and records an audit entry", async () => {
    const { app, userClient, paymentClient, auditLogClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;
    await app.inject({ method: "POST", url: `/seminars/${seminarId}/register`, headers: { "x-user-id": "attendee-1" } });

    const res = await app.inject({
      method: "POST",
      url: `/admin/seminars/${seminarId}/cancel`,
      headers: { "x-user-id": "admin", "x-user-role": "admin", "x-user-username": "boss" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("cancelled");
    expect(paymentClient.refundCalls).toHaveLength(1);
    expect(auditLogClient.calls).toHaveLength(1);
    expect(auditLogClient.calls[0]).toMatchObject({ action: "cancel_seminar", adminUsername: "boss", targetId: seminarId });
  });

  it("allows a superadmin caller, not just admin", async () => {
    const { app, userClient } = build();
    userClient.eligibilityByUser.set("host-1", { canHostSeminar: true });
    const createRes = await createSeminar(app, "host-1");
    const seminarId = createRes.json().id;

    const res = await app.inject({
      method: "POST",
      url: `/admin/seminars/${seminarId}/cancel`,
      headers: { "x-user-id": "super-1", "x-user-role": "superadmin" },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("log level management", () => {
  it("rejects without a valid internal token", async () => {
    const { app } = build();
    const res = await app.inject({ method: "GET", url: "/internal/log-level" });
    expect(res.statusCode).toBe(401);
  });

  it("reads and changes the runtime log level, then resets it", async () => {
    const { app } = build();
    const get = await app.inject({ method: "GET", url: "/internal/log-level", headers: { "x-internal-service-token": TOKEN } });
    expect(get.json().level).toBe("info");

    const set = await app.inject({
      method: "POST",
      url: "/internal/log-level",
      headers: { "x-internal-service-token": TOKEN },
      payload: { level: "debug" },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().level).toBe("debug");

    await app.inject({
      method: "POST",
      url: "/internal/log-level",
      headers: { "x-internal-service-token": TOKEN },
      payload: { level: "info" },
    });
  });

  it("rejects an unrecognized level", async () => {
    const { app } = build();
    const res = await app.inject({
      method: "POST",
      url: "/internal/log-level",
      headers: { "x-internal-service-token": TOKEN },
      payload: { level: "verbose" },
    });
    expect(res.statusCode).toBe(400);
  });
});
