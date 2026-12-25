import { Pool } from "pg";
import {
  CreateSeminarInput,
  DuplicateRegistrationError,
  ListSeminarsQuery,
  Registration,
  Seminar,
  SeminarsRepository,
} from "./repository.js";

function rowToSeminar(row: Record<string, unknown>): Seminar {
  return {
    id: row.id as string,
    hostUserId: row.host_user_id as string,
    title: row.title as string,
    description: (row.description as string | null) ?? null,
    expertiseTypeId: (row.expertise_type_id as string | null) ?? null,
    expertiseLevelId: (row.expertise_level_id as string | null) ?? null,
    topics: (row.topics as unknown[]) ?? [],
    scheduledAt: (row.scheduled_at as Date).toISOString(),
    durationMins: row.duration_mins as number,
    entryFeeCents: row.entry_fee_cents as number,
    joinUrl: (row.join_url as string | null) ?? null,
    providerRoomId: (row.provider_room_id as string | null) ?? null,
    status: row.status as Seminar["status"],
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

function rowToRegistration(row: Record<string, unknown>): Registration {
  return {
    id: row.id as string,
    seminarId: row.seminar_id as string,
    userId: row.user_id as string,
    paymentId: (row.payment_id as string | null) ?? null,
    status: row.status as Registration["status"],
    createdAt: (row.created_at as Date).toISOString(),
  };
}

export class PostgresSeminarsRepository implements SeminarsRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: CreateSeminarInput): Promise<Seminar> {
    const { rows } = await this.pool.query(
      `INSERT INTO seminars
        (host_user_id, title, description, expertise_type_id, expertise_level_id, topics, scheduled_at, duration_mins, entry_fee_cents)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        input.hostUserId,
        input.title,
        input.description,
        input.expertiseTypeId,
        input.expertiseLevelId,
        JSON.stringify(input.topics),
        input.scheduledAt,
        input.durationMins,
        input.entryFeeCents,
      ],
    );
    return rowToSeminar(rows[0]);
  }

  async findById(id: string): Promise<Seminar | null> {
    const { rows } = await this.pool.query("SELECT * FROM seminars WHERE id = $1", [id]);
    return rows[0] ? rowToSeminar(rows[0]) : null;
  }

  async list(query: ListSeminarsQuery): Promise<Seminar[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (query.hostUserId) {
      params.push(query.hostUserId);
      clauses.push(`host_user_id = $${params.length}`);
    }
    // upcoming = still open to join: not completed or cancelled, and not past its end yet,
    // so one that is live right now still shows for latecomers
    if (query.upcoming) {
      clauses.push(`status IN ('scheduled', 'live') AND scheduled_at + duration_mins * interval '1 minute' > now()`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const { rows } = await this.pool.query(`SELECT * FROM seminars ${where} ORDER BY scheduled_at ASC`, params);
    return rows.map(rowToSeminar);
  }

  async update(id: string, patch: Record<string, unknown>): Promise<Seminar | null> {
    const columns: Record<string, string> = {
      title: "title",
      description: "description",
      scheduledAt: "scheduled_at",
      durationMins: "duration_mins",
      entryFeeCents: "entry_fee_cents",
      status: "status",
    };
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in columns)) continue;
      params.push(value);
      sets.push(`${columns[key]} = $${params.length}`);
    }
    if (sets.length === 0) return this.findById(id);
    params.push(id);
    const { rows } = await this.pool.query(
      `UPDATE seminars SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
      params,
    );
    return rows[0] ? rowToSeminar(rows[0]) : null;
  }

  async setJoinUrl(id: string, joinUrl: string, providerRoomId: string): Promise<void> {
    await this.pool.query(
      "UPDATE seminars SET join_url = $1, provider_room_id = $2, updated_at = now() WHERE id = $3",
      [joinUrl, providerRoomId, id],
    );
  }

  async createRegistration(seminarId: string, userId: string): Promise<Registration> {
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO seminar_registrations (seminar_id, user_id) VALUES ($1,$2) RETURNING *`,
        [seminarId, userId],
      );
      return rowToRegistration(rows[0]);
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "23505") {
        throw new DuplicateRegistrationError();
      }
      throw err;
    }
  }

  async attachPayment(registrationId: string, paymentId: string): Promise<void> {
    await this.pool.query("UPDATE seminar_registrations SET payment_id = $1 WHERE id = $2", [paymentId, registrationId]);
  }

  async getRegistration(seminarId: string, userId: string): Promise<Registration | null> {
    const { rows } = await this.pool.query(
      "SELECT * FROM seminar_registrations WHERE seminar_id = $1 AND user_id = $2",
      [seminarId, userId],
    );
    return rows[0] ? rowToRegistration(rows[0]) : null;
  }

  async listRegistrations(seminarId: string): Promise<Registration[]> {
    const { rows } = await this.pool.query("SELECT * FROM seminar_registrations WHERE seminar_id = $1", [seminarId]);
    return rows.map(rowToRegistration);
  }

  async markAttended(seminarId: string, userId: string): Promise<void> {
    await this.pool.query(
      "UPDATE seminar_registrations SET status = 'attended' WHERE seminar_id = $1 AND user_id = $2",
      [seminarId, userId],
    );
  }

  async listDueToStart(now: Date): Promise<Seminar[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM seminars WHERE status = 'scheduled' AND scheduled_at <= $1
         AND scheduled_at + duration_mins * interval '1 minute' > $1`,
      [now.toISOString()],
    );
    return rows.map(rowToSeminar);
  }

  async listDueToFinish(now: Date): Promise<Seminar[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM seminars WHERE status IN ('scheduled', 'live')
         AND scheduled_at + duration_mins * interval '1 minute' <= $1`,
      [now.toISOString()],
    );
    return rows.map(rowToSeminar);
  }
}
