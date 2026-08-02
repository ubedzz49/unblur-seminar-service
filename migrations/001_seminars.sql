CREATE TABLE seminars (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_user_id UUID NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  expertise_type_id UUID,
  expertise_level_id UUID,
  topics JSONB NOT NULL DEFAULT '[]',
  scheduled_at TIMESTAMPTZ NOT NULL,
  duration_mins INTEGER NOT NULL CHECK (duration_mins > 0),
  entry_fee_cents INTEGER NOT NULL CHECK (entry_fee_cents >= 0),
  join_url TEXT,
  provider_room_id TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX seminars_host_user_id_idx ON seminars (host_user_id);
CREATE INDEX seminars_scheduled_at_idx ON seminars (scheduled_at);

CREATE TABLE seminar_registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seminar_id UUID NOT NULL REFERENCES seminars (id),
  user_id UUID NOT NULL,
  payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'attended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (seminar_id, user_id)
);
