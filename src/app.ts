import Fastify, { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { InMemorySeminarsRepository, Seminar, SeminarsRepository, DuplicateRegistrationError } from "./seminars/repository.js";
import { UserClient, FakeUserClient } from "./users/client.js";
import { PaymentClient, FakePaymentClient } from "./payments/client.js";
import { MeetingClient, FakeMeetingClient } from "./meetings/client.js";
import { NotificationClient, FakeNotificationClient } from "./notifications/client.js";
import { AiNotesClient, FakeAiNotesClient } from "./ainotes/client.js";
import { AuditLogClient, FakeAuditLogClient } from "./admin/audit-log-client.js";
import { logger } from "./logger.js";
import { clock } from "./clock.js";

// The stored room link opens the room for whoever holds it (with LiveKit it carries a guest
// token), so user-facing reads never include it: attendees get their own link from join-url,
// which checks registration first. hasRoom tells the UI whether a room exists yet.
export function toPublicSeminar(seminar: Seminar): Omit<Seminar, "joinUrl" | "providerRoomId"> & { hasRoom: boolean } {
  const { joinUrl, providerRoomId: _providerRoomId, ...rest } = seminar;
  return { ...rest, hasRoom: joinUrl !== null };
}

// how long after the scheduled end a personal join link still works
const JOIN_GRACE_MINS = 30;

interface CreateSeminarBody {
  title?: string;
  description?: string;
  expertiseTypeId?: string;
  expertiseLevelId?: string;
  topics?: unknown[];
  scheduledAt?: string;
  durationMins?: number;
  entryFeeCents?: number;
}

interface UpdateSeminarBody {
  title?: string;
  description?: string;
  scheduledAt?: string;
  durationMins?: number;
  entryFeeCents?: number;
  status?: "cancelled";
}

export function buildApp(
  seminarsRepository: SeminarsRepository = new InMemorySeminarsRepository(),
  userClient: UserClient = new FakeUserClient(),
  paymentClient: PaymentClient = new FakePaymentClient(),
  meetingClient: MeetingClient = new FakeMeetingClient(),
  notificationClient: NotificationClient = new FakeNotificationClient(),
  aiNotesClient: AiNotesClient = new FakeAiNotesClient(),
  internalServiceToken: string | undefined = process.env.INTERNAL_SERVICE_TOKEN,
  auditLogClient: AuditLogClient = new FakeAuditLogClient(),
): FastifyInstance {
  const app = Fastify(
    process.env.NODE_ENV === "test"
      ? { logger: false }
      : { loggerInstance: logger as unknown as FastifyBaseLogger },
  );

  // same empty-body-with-json-content-type fix every other service in this project needs
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
    if (body === "") {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.get("/healthz", async () => ({ status: "ok" }));

  app.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.url.startsWith("/internal/")) return;
    const token = request.headers["x-internal-service-token"];
    if (!token || token !== internalServiceToken) {
      return reply.code(401).send({ error: "invalid internal service token" });
    }
  });

  const VALID_LOG_LEVELS = ["info", "debug", "error"];

  // runtime-mutable logging verbosity, no redeploy needed -- see src/logger.ts for the custom
  // info<debug<error severity ordering this project uses (not pino's default trace<debug<info<
  // warn<error<fatal). Gated the same as every other /internal/ route.
  app.get("/internal/log-level", async (_request, reply) => {
    return reply.send({ level: logger.level });
  });

  app.post<{ Body: { level?: string } }>("/internal/log-level", async (request, reply) => {
    const { level } = request.body ?? {};
    if (typeof level !== "string" || !VALID_LOG_LEVELS.includes(level)) {
      return reply.code(400).send({ error: `level must be one of ${VALID_LOG_LEVELS.join(", ")}` });
    }
    logger.level = level;
    request.log.info({ level }, "log level changed at runtime");
    return reply.send({ level: logger.level });
  });

  app.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.url.startsWith("/internal/") || request.url.split("?")[0] === "/healthz") return;
    const userId = request.headers["x-user-id"];
    if (!userId) {
      return reply.code(401).send({ error: "missing X-User-Id header" });
    }
  });

  function requireAdminRole(request: FastifyRequest, reply: FastifyReply): boolean {
    const role = request.headers["x-user-role"];
    if (role !== "admin" && role !== "superadmin") {
      reply.code(403).send({ error: "admin access required" });
      return false;
    }
    return true;
  }

  app.get("/seminars/eligibility", async (request) => {
    const userId = request.headers["x-user-id"] as string;
    const eligibility = await userClient.getEligibility(userId);
    return eligibility;
  });

  app.post<{ Body: CreateSeminarBody }>("/seminars", async (request, reply) => {
    const hostUserId = request.headers["x-user-id"] as string;
    const b = request.body ?? {};

    if (typeof b.title !== "string" || b.title.trim().length === 0) {
      return reply.code(400).send({ error: "title is required" });
    }
    if (typeof b.scheduledAt !== "string" || Number.isNaN(new Date(b.scheduledAt).getTime())) {
      return reply.code(400).send({ error: "scheduledAt must be a valid date string" });
    }
    if (typeof b.durationMins !== "number" || b.durationMins <= 0) {
      return reply.code(400).send({ error: "durationMins must be a positive number" });
    }
    if (typeof b.entryFeeCents !== "number" || b.entryFeeCents < 0) {
      return reply.code(400).send({ error: "entryFeeCents must be a non-negative number" });
    }

    const eligibility = await userClient.getEligibility(hostUserId);
    if (!eligibility.canHostSeminar) {
      return reply.code(403).send({ error: "not eligible to host a seminar (300+ minutes resolved, 3.5+ avg rating required)" });
    }

    const seminar = await seminarsRepository.create({
      hostUserId,
      title: b.title.trim(),
      description: b.description ?? null,
      expertiseTypeId: b.expertiseTypeId ?? null,
      expertiseLevelId: b.expertiseLevelId ?? null,
      topics: b.topics ?? [],
      scheduledAt: b.scheduledAt,
      durationMins: b.durationMins,
      entryFeeCents: b.entryFeeCents,
    });

    request.log.info({ seminarId: seminar.id, hostUserId }, "seminar created");
    return reply.code(201).send(seminar);
  });

  app.get<{ Querystring: { upcoming?: string; hostUserId?: string } }>("/seminars", async (request) => {
    const { upcoming, hostUserId } = request.query ?? {};
    return (await seminarsRepository.list({ upcoming: upcoming === "true", hostUserId })).map(toPublicSeminar);
  });

  app.get<{ Params: { id: string } }>("/seminars/:id", async (request, reply) => {
    const userId = request.headers["x-user-id"] as string | undefined;
    const seminar = await seminarsRepository.findById(request.params.id);
    if (!seminar) return reply.code(404).send({ error: "seminar not found" });
    // so the page shows "You're registered" after a reload, not the register button again
    const registration = userId ? await seminarsRepository.getRegistration(seminar.id, userId) : null;
    return { ...toPublicSeminar(seminar), viewerRegistered: registration !== null };
  });

  app.patch<{ Params: { id: string }; Body: UpdateSeminarBody }>("/seminars/:id", async (request, reply) => {
    const userId = request.headers["x-user-id"] as string;
    const seminar = await seminarsRepository.findById(request.params.id);
    if (!seminar) return reply.code(404).send({ error: "seminar not found" });
    if (seminar.hostUserId !== userId) return reply.code(403).send({ error: "only the host can update this seminar" });

    const cancelling = request.body?.status === "cancelled";
    if (cancelling && seminar.status !== "cancelled") {
      const registrations = await seminarsRepository.listRegistrations(seminar.id);
      for (const reg of registrations) {
        if (reg.paymentId) {
          try {
            await paymentClient.refundPayment(reg.paymentId);
          } catch (err) {
            request.log.error({ err, registrationId: reg.id }, "failed to refund registration on cancel");
          }
        }
      }
    }

    const updated = await seminarsRepository.update(request.params.id, request.body ?? {});
    return updated ? toPublicSeminar(updated) : updated;
  });

  app.post<{ Params: { id: string } }>("/seminars/:id/register", async (request, reply) => {
    const userId = request.headers["x-user-id"] as string;
    const seminar = await seminarsRepository.findById(request.params.id);
    if (!seminar) return reply.code(404).send({ error: "seminar not found" });
    if (seminar.status !== "scheduled") return reply.code(409).send({ error: "seminar is not open for registration" });
    if (seminar.hostUserId === userId) return reply.code(400).send({ error: "host cannot register for their own seminar" });

    let registration;
    try {
      registration = await seminarsRepository.createRegistration(seminar.id, userId);
    } catch (err) {
      if (err instanceof DuplicateRegistrationError) {
        const existing = await seminarsRepository.getRegistration(seminar.id, userId);
        return reply.code(200).send(existing);
      }
      throw err;
    }

    if (seminar.entryFeeCents > 0) {
      const { paymentId } = await paymentClient.collectPayment({
        userId,
        amountCents: seminar.entryFeeCents,
        type: "seminar_entry",
        referenceType: "seminar_registration",
        referenceId: registration.id,
        recipientUserId: seminar.hostUserId,
      });
      await seminarsRepository.attachPayment(registration.id, paymentId);
      registration = { ...registration, paymentId };
    }

    await notificationClient.notify({
      userId: seminar.hostUserId,
      type: "seminar_registration_received",
      referenceType: "seminar",
      referenceId: seminar.id,
      title: "New registration for your seminar",
    });

    request.log.info({ seminarId: seminar.id, userId }, "seminar registration created");
    return reply.code(201).send(registration);
  });

  app.get<{ Params: { id: string } }>("/seminars/:id/join-url", async (request, reply) => {
    const userId = request.headers["x-user-id"] as string;
    const seminar = await seminarsRepository.findById(request.params.id);
    if (!seminar) return reply.code(404).send({ error: "seminar not found" });

    const isHost = seminar.hostUserId === userId;
    if (!isHost) {
      const registration = await seminarsRepository.getRegistration(seminar.id, userId);
      if (!registration) return reply.code(403).send({ error: "must be registered to get the join link" });
      // getting the link once the seminar has started is our signal they turned up
      if (seminar.status === "live" && registration.status !== "attended") {
        await seminarsRepository.markAttended(seminar.id, userId);
      }
    }

    let joinUrl = seminar.joinUrl;
    let providerRoomId = seminar.providerRoomId;
    if (!joinUrl) {
      const room = await meetingClient.createRoom(seminar.id, seminar.durationMins);
      await seminarsRepository.setJoinUrl(seminar.id, room.joinUrl, room.providerRoomId);
      joinUrl = room.joinUrl;
      providerRoomId = room.providerRoomId;
    }
    if (!providerRoomId) return reply.send({ joinUrl });

    // each caller gets their own link; the shared one is only a fallback if minting fails
    const expiresAt = new Date(
      new Date(seminar.scheduledAt).getTime() + (seminar.durationMins + JOIN_GRACE_MINS) * 60_000,
    ).toISOString();
    try {
      return reply.send({ joinUrl: await meetingClient.mintJoinToken(providerRoomId, joinUrl, userId, expiresAt) });
    } catch (err) {
      request.log.warn({ seminarId: seminar.id, err }, "minting a personal join link failed, sending the shared one");
      return reply.send({ joinUrl });
    }
  });

  // Marks a seminar completed: ends the room, credits registrants who joined with listening time,
  // and triggers AI notes for the host and registrants who have them on.
  async function completeSeminar(seminar: Seminar): Promise<Seminar | null> {
    if (seminar.status === "completed" || seminar.status === "cancelled") return seminar;

    if (seminar.providerRoomId) {
      try {
        await meetingClient.endRoom(seminar.providerRoomId);
      } catch (err) {
        app.log.warn({ seminarId: seminar.id, err }, "couldn't end the seminar room, completing anyway");
      }
    }
    const updated = await seminarsRepository.update(seminar.id, { status: "completed" });

    const registrations = await seminarsRepository.listRegistrations(seminar.id);
    for (const r of registrations.filter((reg) => reg.status === "attended")) {
      await userClient.incrementMinutesListener(r.userId, seminar.durationMins);
    }

    const participantUserIds = [seminar.hostUserId, ...registrations.map((r) => r.userId)];
    const enabledUserIds = await userClient.getAiNotesEnabledUserIds(participantUserIds);
    if (enabledUserIds.length > 0) {
      await aiNotesClient.trigger({
        referenceType: "seminar",
        referenceId: seminar.id,
        participantUserIds: enabledUserIds,
        providerRoomId: seminar.providerRoomId ?? undefined,
      });
    }

    app.log.info({ seminarId: seminar.id }, "seminar completed");
    return updated;
  }

  app.post<{ Params: { id: string } }>("/internal/seminars/:id/complete", async (request, reply) => {
    const seminar = await seminarsRepository.findById(request.params.id);
    if (!seminar) return reply.code(404).send({ error: "seminar not found" });
    return reply.send(await completeSeminar(seminar));
  });

  // Run every minute by index.ts: seminars whose time is up are completed, and ones that have
  // started go live. Each is handled on its own so one failure doesn't hold up the rest.
  app.post("/internal/seminars/sweep", async (_request, reply) => {
    const now = new Date(clock.now());
    const summary = { started: 0, completed: 0, failed: 0 };
    for (const seminar of await seminarsRepository.listDueToFinish(now)) {
      try {
        await completeSeminar(seminar);
        summary.completed++;
      } catch (err) {
        summary.failed++;
        app.log.error({ seminarId: seminar.id, err }, "seminar sweep: completing failed");
      }
    }
    for (const seminar of await seminarsRepository.listDueToStart(now)) {
      try {
        await seminarsRepository.update(seminar.id, { status: "live" });
        summary.started++;
      } catch (err) {
        summary.failed++;
        app.log.error({ seminarId: seminar.id, err }, "seminar sweep: going live failed");
      }
    }
    if (summary.started + summary.completed + summary.failed > 0) app.log.info(summary, "seminar sweep");
    return reply.send(summary);
  });

  app.get("/admin/seminars", async (request, reply) => {
    if (!requireAdminRole(request, reply)) return;
    return seminarsRepository.list({});
  });

  // refunds every registrant plus marks cancelled -- the admin-side fan-out the version plan
  // calls out as missing for any reference type today
  app.post<{ Params: { id: string } }>("/admin/seminars/:id/cancel", async (request, reply) => {
    if (!requireAdminRole(request, reply)) return;

    const seminar = await seminarsRepository.findById(request.params.id);
    if (!seminar) return reply.code(404).send({ error: "seminar not found" });
    if (seminar.status === "cancelled") return reply.send(seminar);

    const registrations = await seminarsRepository.listRegistrations(seminar.id);
    for (const reg of registrations) {
      if (reg.paymentId) {
        try {
          await paymentClient.refundPayment(reg.paymentId);
        } catch (err) {
          request.log.error({ err, registrationId: reg.id }, "admin cancel: failed to refund registration");
        }
      }
    }

    const updated = await seminarsRepository.update(seminar.id, { status: "cancelled" });
    await auditLogClient.record({
      adminUserId: (request.headers["x-user-id"] as string) ?? "unknown",
      adminUsername: (request.headers["x-user-username"] as string) ?? "unknown",
      action: "cancel_seminar",
      targetType: "seminar",
      targetId: seminar.id,
      metadata: { refunded: registrations.length },
    });
    request.log.info({ seminarId: seminar.id, refunded: registrations.length }, "seminar cancelled by admin");
    return reply.send(updated);
  });

  return app;
}
