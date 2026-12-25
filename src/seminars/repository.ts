export interface Seminar {
  id: string;
  hostUserId: string;
  title: string;
  description: string | null;
  expertiseTypeId: string | null;
  expertiseLevelId: string | null;
  topics: unknown[];
  scheduledAt: string;
  durationMins: number;
  entryFeeCents: number;
  joinUrl: string | null;
  providerRoomId: string | null;
  status: "scheduled" | "live" | "completed" | "cancelled";
  createdAt: string;
  updatedAt: string;
}

export interface Registration {
  id: string;
  seminarId: string;
  userId: string;
  paymentId: string | null;
  status: "registered" | "attended";
  createdAt: string;
}

export interface CreateSeminarInput {
  hostUserId: string;
  title: string;
  description: string | null;
  expertiseTypeId: string | null;
  expertiseLevelId: string | null;
  topics: unknown[];
  scheduledAt: string;
  durationMins: number;
  entryFeeCents: number;
}

export interface ListSeminarsQuery {
  upcoming?: boolean;
  hostUserId?: string;
}

export class DuplicateRegistrationError extends Error {}

export interface SeminarsRepository {
  create(input: CreateSeminarInput): Promise<Seminar>;
  findById(id: string): Promise<Seminar | null>;
  list(query: ListSeminarsQuery): Promise<Seminar[]>;
  update(id: string, patch: Partial<Pick<Seminar, "title" | "description" | "scheduledAt" | "durationMins" | "entryFeeCents" | "status">>): Promise<Seminar | null>;
  setJoinUrl(id: string, joinUrl: string, providerRoomId: string): Promise<void>;

  createRegistration(seminarId: string, userId: string): Promise<Registration>;
  attachPayment(registrationId: string, paymentId: string): Promise<void>;
  getRegistration(seminarId: string, userId: string): Promise<Registration | null>;
  listRegistrations(seminarId: string): Promise<Registration[]>;
  markAttended(seminarId: string, userId: string): Promise<void>;

  // lifecycle sweep
  listDueToStart(now: Date): Promise<Seminar[]>;
  listDueToFinish(now: Date): Promise<Seminar[]>;
}

export function seminarEndsAt(s: Pick<Seminar, "scheduledAt" | "durationMins">): number {
  return new Date(s.scheduledAt).getTime() + s.durationMins * 60_000;
}

// test-only
export class InMemorySeminarsRepository implements SeminarsRepository {
  private seminars = new Map<string, Seminar>();
  private registrations = new Map<string, Registration>();
  private nextId = 1;

  async create(input: CreateSeminarInput): Promise<Seminar> {
    const id = `seminar-${this.nextId++}`;
    const now = new Date().toISOString();
    const seminar: Seminar = {
      id,
      hostUserId: input.hostUserId,
      title: input.title,
      description: input.description,
      expertiseTypeId: input.expertiseTypeId,
      expertiseLevelId: input.expertiseLevelId,
      topics: input.topics,
      scheduledAt: input.scheduledAt,
      durationMins: input.durationMins,
      entryFeeCents: input.entryFeeCents,
      joinUrl: null,
      providerRoomId: null,
      status: "scheduled",
      createdAt: now,
      updatedAt: now,
    };
    this.seminars.set(id, seminar);
    return seminar;
  }

  async findById(id: string): Promise<Seminar | null> {
    return this.seminars.get(id) ?? null;
  }

  async list(query: ListSeminarsQuery): Promise<Seminar[]> {
    let all = Array.from(this.seminars.values());
    if (query.hostUserId) all = all.filter((s) => s.hostUserId === query.hostUserId);
    if (query.upcoming) {
      all = all.filter(
        (s) =>
          (s.status === "scheduled" || s.status === "live") &&
          new Date(s.scheduledAt).getTime() + s.durationMins * 60_000 > Date.now(),
      );
    }
    return all.sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
  }

  async update(id: string, patch: Partial<Seminar>): Promise<Seminar | null> {
    const existing = this.seminars.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    this.seminars.set(id, updated);
    return updated;
  }

  async setJoinUrl(id: string, joinUrl: string, providerRoomId: string): Promise<void> {
    const existing = this.seminars.get(id);
    if (!existing) return;
    this.seminars.set(id, { ...existing, joinUrl, providerRoomId, updatedAt: new Date().toISOString() });
  }

  async createRegistration(seminarId: string, userId: string): Promise<Registration> {
    const key = `${seminarId}:${userId}`;
    if (Array.from(this.registrations.values()).some((r) => r.seminarId === seminarId && r.userId === userId)) {
      throw new DuplicateRegistrationError();
    }
    const registration: Registration = {
      id: `reg-${this.nextId++}`,
      seminarId,
      userId,
      paymentId: null,
      status: "registered",
      createdAt: new Date().toISOString(),
    };
    this.registrations.set(key, registration);
    return registration;
  }

  async attachPayment(registrationId: string, paymentId: string): Promise<void> {
    for (const [key, reg] of this.registrations) {
      if (reg.id === registrationId) {
        this.registrations.set(key, { ...reg, paymentId });
        return;
      }
    }
  }

  async getRegistration(seminarId: string, userId: string): Promise<Registration | null> {
    return this.registrations.get(`${seminarId}:${userId}`) ?? null;
  }

  async listRegistrations(seminarId: string): Promise<Registration[]> {
    return Array.from(this.registrations.values()).filter((r) => r.seminarId === seminarId);
  }

  async markAttended(seminarId: string, userId: string): Promise<void> {
    const key = `${seminarId}:${userId}`;
    const reg = this.registrations.get(key);
    if (reg) this.registrations.set(key, { ...reg, status: "attended" });
  }

  async listDueToStart(now: Date): Promise<Seminar[]> {
    return Array.from(this.seminars.values()).filter(
      (s) => s.status === "scheduled" && new Date(s.scheduledAt).getTime() <= now.getTime() && seminarEndsAt(s) > now.getTime(),
    );
  }

  async listDueToFinish(now: Date): Promise<Seminar[]> {
    return Array.from(this.seminars.values()).filter(
      (s) => (s.status === "scheduled" || s.status === "live") && seminarEndsAt(s) <= now.getTime(),
    );
  }
}
