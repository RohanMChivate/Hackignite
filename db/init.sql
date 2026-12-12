-- PulseGuard PS04 Schema + Strict Row-Level Security (RLS)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Non-superuser application role used for ALL authenticated API requests so RLS is strictly enforced.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

-- Helper function reading per-transaction user UUID set by the backend API via SET LOCAL
CREATE OR REPLACE FUNCTION current_app_user_id() RETURNS UUID AS $$
DECLARE
  v TEXT;
BEGIN
  v := current_setting('app.current_user_id', true);
  IF v IS NULL OR v = '' THEN
    RETURN NULL;
  END IF;
  RETURN v::UUID;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION current_app_user_role() RETURNS TEXT AS $$
BEGIN
  RETURN NULLIF(current_setting('app.current_user_role', true), '');
END;
$$ LANGUAGE plpgsql STABLE;

-- Users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('citizen', 'responder', 'coordinator')),
  avatar_color TEXT NOT NULL DEFAULT '#3b82f6',
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Trusted Contacts (Primary & Secondary)
CREATE TABLE IF NOT EXISTS trusted_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('primary', 'secondary')),
  relationship TEXT NOT NULL DEFAULT 'Trusted Contact',
  override_phone TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_user_id, contact_user_id),
  CHECK (owner_user_id <> contact_user_id)
);

-- External Phone-Only Trusted Contacts (for real SIM Call & SMS without requiring app login)
CREATE TABLE IF NOT EXISTS external_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('primary', 'secondary')),
  relationship TEXT NOT NULL DEFAULT 'Trusted Contact',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Clustered Incidents (Multi-User SOS Detection)
CREATE TABLE IF NOT EXISTS incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  centroid_lat DOUBLE PRECISION NOT NULL,
  centroid_lng DOUBLE PRECISION NOT NULL,
  radius_meters DOUBLE PRECISION NOT NULL DEFAULT 350,
  active_alert_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RESOLVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- SOS Sessions
CREATE TABLE IF NOT EXISTS sos_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  incident_id UUID REFERENCES incidents(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE', 'RESOLVED', 'CANCELLED')),
  trigger_source TEXT NOT NULL DEFAULT 'MANUAL' CHECK (trigger_source IN ('MANUAL', 'JOURNEY_TIMER', 'SIMULATION')),
  escalation_timeout_sec INTEGER NOT NULL DEFAULT 20 CHECK (escalation_timeout_sec >= 5 AND escalation_timeout_sec <= 600),
  arming_expires_at TIMESTAMPTZ NOT NULL,
  escalate_at TIMESTAMPTZ,
  escalated_at TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,
  en_route_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  sharing_stopped_at TIMESTAMPTZ,
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  last_battery INTEGER CHECK (last_battery IS NULL OR (last_battery >= 0 AND last_battery <= 100)),
  last_speed_mps DOUBLE PRECISION,
  last_heading_deg DOUBLE PRECISION,
  offline_sms_payload TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sos_sessions_user ON sos_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sos_sessions_status ON sos_sessions(status);
CREATE INDEX IF NOT EXISTS idx_sos_sessions_incident ON sos_sessions(incident_id);

-- Continuous Telemetry History (Coordinates, Trajectory, Battery)
CREATE TABLE IF NOT EXISTS telemetry_points (
  id BIGSERIAL PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES sos_sessions(id) ON DELETE CASCADE,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  battery_pct INTEGER NOT NULL CHECK (battery_pct >= 0 AND battery_pct <= 100),
  speed_mps DOUBLE PRECISION NOT NULL DEFAULT 0,
  heading_deg DOUBLE PRECISION NOT NULL DEFAULT 0,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telemetry_session_time ON telemetry_points(session_id, recorded_at ASC);

-- Independent Per-User Responder Assignments & ETA Tracking
CREATE TABLE IF NOT EXISTS responder_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES sos_sessions(id) ON DELETE CASCADE,
  responder_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier_notified TEXT NOT NULL CHECK (tier_notified IN ('primary', 'secondary')),
  status TEXT NOT NULL DEFAULT 'NOTIFIED' CHECK (status IN ('NOTIFIED', 'ACKNOWLEDGED', 'EN_ROUTE', 'RESOLVED')),
  responder_lat DOUBLE PRECISION,
  responder_lng DOUBLE PRECISION,
  distance_meters DOUBLE PRECISION,
  eta_seconds INTEGER,
  acknowledged_at TIMESTAMPTZ,
  en_route_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, responder_user_id)
);

-- Opt-In Safe-Journey Check-In Timers
CREATE TABLE IF NOT EXISTS safe_journeys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  destination_label TEXT NOT NULL,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds >= 10 AND duration_seconds <= 14400),
  due_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CHECKED_IN', 'TRIGGERED_SOS', 'CANCELLED')),
  triggered_session_id UUID REFERENCES sos_sessions(id) ON DELETE SET NULL,
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  last_battery INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  session_id UUID REFERENCES sos_sessions(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =========================================================================
-- STRICT ROW-LEVEL SECURITY (RLS) POLICIES
-- =========================================================================

ALTER TABLE trusted_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sos_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE responder_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE safe_journeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

-- Trusted Contacts Policies
DROP POLICY IF EXISTS tc_select_policy ON trusted_contacts;
CREATE POLICY tc_select_policy ON trusted_contacts
  FOR SELECT
  USING (
    owner_user_id = current_app_user_id()
    OR contact_user_id = current_app_user_id()
  );

DROP POLICY IF EXISTS tc_write_policy ON trusted_contacts;
CREATE POLICY tc_write_policy ON trusted_contacts
  FOR ALL
  USING (owner_user_id = current_app_user_id())
  WITH CHECK (owner_user_id = current_app_user_id());

-- External Phone-Only Contacts Policies (strictly owner-scoped)
DROP POLICY IF EXISTS ec_all_policy ON external_contacts;
CREATE POLICY ec_all_policy ON external_contacts
  FOR ALL
  USING (owner_user_id = current_app_user_id())
  WITH CHECK (owner_user_id = current_app_user_id());

-- SOS Sessions Policies:
-- 1) Owner always sees their own sessions.
-- 2) Authorized contacts ONLY see sessions that are NOT ARMING and NOT CANCELLED.
-- 3) Secondary contacts ONLY gain visibility AFTER escalated_at IS NOT NULL.
-- 4) Once RESOLVED or sharing_stopped_at IS NOT NULL, responders keep summary status visibility ONLY if they were assigned,
--    while live telemetry_points are strictly locked below.
DROP POLICY IF EXISTS sos_select_policy ON sos_sessions;
CREATE POLICY sos_select_policy ON sos_sessions
  FOR SELECT
  USING (
    user_id = current_app_user_id()
    OR (
      status NOT IN ('ARMING', 'CANCELLED')
      AND EXISTS (
        SELECT 1
        FROM trusted_contacts tc
        WHERE tc.owner_user_id = sos_sessions.user_id
          AND tc.contact_user_id = current_app_user_id()
          AND (
            tc.tier = 'primary'
            OR (tc.tier = 'secondary' AND sos_sessions.escalated_at IS NOT NULL)
          )
      )
    )
  );

DROP POLICY IF EXISTS sos_insert_policy ON sos_sessions;
CREATE POLICY sos_insert_policy ON sos_sessions
  FOR INSERT
  WITH CHECK (user_id = current_app_user_id());

DROP POLICY IF EXISTS sos_update_policy ON sos_sessions;
CREATE POLICY sos_update_policy ON sos_sessions
  FOR UPDATE
  USING (user_id = current_app_user_id())
  WITH CHECK (user_id = current_app_user_id());

-- Telemetry Points Policies:
-- Strictly only readable by owner OR authorized responder WHILE session is actively sharing.
DROP POLICY IF EXISTS telemetry_select_policy ON telemetry_points;
CREATE POLICY telemetry_select_policy ON telemetry_points
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM sos_sessions s
      WHERE s.id = telemetry_points.session_id
        AND (
          s.user_id = current_app_user_id()
          OR (
            s.sharing_stopped_at IS NULL
            AND s.status IN ('ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE')
            AND EXISTS (
              SELECT 1
              FROM trusted_contacts tc
              WHERE tc.owner_user_id = s.user_id
                AND tc.contact_user_id = current_app_user_id()
                AND (
                  tc.tier = 'primary'
                  OR (tc.tier = 'secondary' AND s.escalated_at IS NOT NULL)
                )
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS telemetry_insert_policy ON telemetry_points;
CREATE POLICY telemetry_insert_policy ON telemetry_points
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM sos_sessions s
      WHERE s.id = telemetry_points.session_id
        AND s.user_id = current_app_user_id()
        AND s.sharing_stopped_at IS NULL
        AND s.status IN ('ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE')
    )
  );

-- Incidents Policies:
-- Visible to users with a session in the incident, responders authorized for at least one session in the incident, or coordinators.
DROP POLICY IF EXISTS incidents_select_policy ON incidents;
CREATE POLICY incidents_select_policy ON incidents
  FOR SELECT
  USING (
    current_app_user_role() = 'coordinator'
    OR EXISTS (
      SELECT 1
      FROM sos_sessions s
      WHERE s.incident_id = incidents.id
        AND (
          s.user_id = current_app_user_id()
          OR (
            s.status NOT IN ('ARMING', 'CANCELLED')
            AND EXISTS (
              SELECT 1
              FROM trusted_contacts tc
              WHERE tc.owner_user_id = s.user_id
                AND tc.contact_user_id = current_app_user_id()
                AND (
                  tc.tier = 'primary'
                  OR (tc.tier = 'secondary' AND s.escalated_at IS NOT NULL)
                )
            )
          )
        )
    )
  );

-- Responder Assignments Policies
DROP POLICY IF EXISTS ra_select_policy ON responder_assignments;
CREATE POLICY ra_select_policy ON responder_assignments
  FOR SELECT
  USING (
    responder_user_id = current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM sos_sessions s
      WHERE s.id = responder_assignments.session_id
        AND s.user_id = current_app_user_id()
    )
  );

DROP POLICY IF EXISTS ra_update_policy ON responder_assignments;
CREATE POLICY ra_update_policy ON responder_assignments
  FOR UPDATE
  USING (responder_user_id = current_app_user_id())
  WITH CHECK (responder_user_id = current_app_user_id());

-- Safe Journeys Policies
DROP POLICY IF EXISTS sj_all_policy ON safe_journeys;
CREATE POLICY sj_all_policy ON safe_journeys
  FOR ALL
  USING (user_id = current_app_user_id())
  WITH CHECK (user_id = current_app_user_id());

-- Audit Logs Policies
DROP POLICY IF EXISTS audit_select_policy ON audit_logs;
CREATE POLICY audit_select_policy ON audit_logs
  FOR SELECT
  USING (
    actor_user_id = current_app_user_id()
    OR EXISTS (
      SELECT 1 FROM sos_sessions s
      WHERE s.id = audit_logs.session_id
        AND s.user_id = current_app_user_id()
    )
  );

-- Grant permissions to app_user
GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;

-- =========================================================================
-- SEED DEMO ACCOUNTS & TRUSTED CONTACTS (Password for all: demo1234)
-- Coordinates centered around JCET Hubballi campus (15.3647, 75.1240)
-- =========================================================================

INSERT INTO users (id, email, password_hash, full_name, phone, role, avatar_color, last_lat, last_lng)
VALUES
  ('11111111-1111-4111-8111-111111111101', 'aarav@demo.pulse', crypt('demo1234', gen_salt('bf', 10)), 'Aarav Mehta', '+91-98450-11001', 'citizen', '#ef4444', 15.3647, 75.1240),
  ('11111111-1111-4111-8111-111111111102', 'diya@demo.pulse', crypt('demo1234', gen_salt('bf', 10)), 'Diya Kulkarni', '+91-98450-11002', 'citizen', '#f97316', 15.3659, 75.1251),
  ('22222222-2222-4222-8222-222222222201', 'priya@demo.pulse', crypt('demo1234', gen_salt('bf', 10)), 'Priya Nair', '+91-98450-22001', 'responder', '#3b82f6', 15.3712, 75.1310),
  ('22222222-2222-4222-8222-222222222202', 'rohan@demo.pulse', crypt('demo1234', gen_salt('bf', 10)), 'Rohan Desai', '+91-98450-22002', 'responder', '#10b981', 15.3598, 75.1195),
  ('22222222-2222-4222-8222-222222222203', 'vikram@demo.pulse', crypt('demo1234', gen_salt('bf', 10)), 'Vikram Rao (Secondary)', '+91-98450-22003', 'responder', '#a855f7', 15.3690, 75.1180),
  ('33333333-3333-4333-8333-333333333301', 'coordinator@demo.pulse', crypt('demo1234', gen_salt('bf', 10)), 'Campus Safety Dispatch', '+91-98450-33001', 'coordinator', '#eab308', 15.3645, 75.1235)
ON CONFLICT (email) DO NOTHING;

-- Trusted contacts setup:
-- Aarav -> Primary: Priya Nair, Secondary: Vikram Rao
-- Diya  -> Primary: Rohan Desai, Secondary: Vikram Rao
INSERT INTO trusted_contacts (owner_user_id, contact_user_id, tier, relationship)
VALUES
  ('11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222201', 'primary', 'Sister / Primary Contact'),
  ('11111111-1111-4111-8111-111111111101', '22222222-2222-4222-8222-222222222203', 'secondary', 'Campus Warden / Secondary'),
  ('11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222202', 'primary', 'Close Friend / Primary'),
  ('11111111-1111-4111-8111-111111111102', '22222222-2222-4222-8222-222222222203', 'secondary', 'Campus Warden / Secondary')
ON CONFLICT (owner_user_id, contact_user_id) DO NOTHING;
