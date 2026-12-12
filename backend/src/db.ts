import bcrypt from 'bcryptjs';
import { Collection, Db, MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';

export interface UserDoc {
  _id: string;
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  phone: string;
  role: 'citizen' | 'responder' | 'coordinator';
  avatar_color: string;
  last_lat: number | null;
  last_lng: number | null;
  created_at: Date;
}

export interface TrustedContactDoc {
  _id: string;
  id: string;
  owner_user_id: string;
  contact_user_id: string;
  tier: 'primary' | 'secondary';
  relationship: string;
  override_phone: string | null;
  created_at: Date;
}

export interface ExternalContactDoc {
  _id: string;
  id: string;
  owner_user_id: string;
  full_name: string;
  phone: string;
  tier: 'primary' | 'secondary';
  relationship: string;
  created_at: Date;
}

export interface IncidentDoc {
  _id: string;
  id: string;
  code: string;
  centroid_lat: number;
  centroid_lng: number;
  radius_meters: number;
  active_alert_count: number;
  status: 'ACTIVE' | 'RESOLVED';
  created_at: Date;
  updated_at: Date;
}

export interface SosSessionDoc {
  _id: string;
  id: string;
  user_id: string;
  incident_id: string | null;
  status:
    | 'ARMING'
    | 'ACTIVE'
    | 'ESCALATED'
    | 'ACKNOWLEDGED'
    | 'EN_ROUTE'
    | 'RESOLVED'
    | 'CANCELLED';
  trigger_source: 'MANUAL' | 'JOURNEY_TIMER' | 'SIMULATION';
  escalation_timeout_sec: number;
  arming_expires_at: Date;
  escalate_at: Date | null;
  escalated_at: Date | null;
  acknowledged_at: Date | null;
  en_route_at: Date | null;
  resolved_at: Date | null;
  cancelled_at: Date | null;
  sharing_stopped_at: Date | null;
  last_lat: number | null;
  last_lng: number | null;
  last_battery_pct: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface TelemetryPointDoc {
  _id: string;
  id: string;
  sos_session_id: string;
  user_id: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  battery_pct: number | null;
  is_simulated: boolean;
  recorded_at: Date;
}

export interface ResponderAssignmentDoc {
  _id: string;
  id: string;
  sos_session_id: string;
  responder_user_id: string;
  tier: 'primary' | 'secondary';
  status: 'NOTIFIED' | 'ACKNOWLEDGED' | 'EN_ROUTE' | 'ARRIVED' | 'RELEASED';
  notified_at: Date;
  acknowledged_at: Date | null;
  en_route_at: Date | null;
  updated_at: Date;
}

export interface SafeJourneyDoc {
  _id: string;
  id: string;
  user_id: string;
  destination_label: string;
  expected_minutes: number;
  expires_at: Date;
  status: 'ACTIVE' | 'COMPLETED' | 'EXPIRED_SOS' | 'CANCELLED';
  last_lat: number | null;
  last_lng: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface AuditLogDoc {
  _id: string;
  id: string;
  sos_session_id: string | null;
  actor_user_id: string | null;
  event_type: string;
  detail: Record<string, unknown>;
  created_at: Date;
}

const client = new MongoClient(config.mongodbUri);
let dbInstance: Db | null = null;

export async function getDb(): Promise<Db> {
  if (!dbInstance) {
    await client.connect();
    dbInstance = client.db();
  }
  return dbInstance;
}

export async function closeDb(): Promise<void> {
  if (dbInstance) {
    await client.close();
    dbInstance = null;
  }
}

export async function col<T extends { _id: string }>(name: string): Promise<Collection<T>> {
  const db = await getDb();
  return db.collection<T>(name);
}

/**
 * Ensures MongoDB indexes and seeds demo accounts/trusted contacts on first run.
 */
export async function ensureSchemaMigrations(): Promise<void> {
  const db = await getDb();

  const users = db.collection<UserDoc>('users');
  const trustedContacts = db.collection<TrustedContactDoc>('trusted_contacts');
  const incidents = db.collection<IncidentDoc>('incidents');
  const sosSessions = db.collection<SosSessionDoc>('sos_sessions');
  const telemetry = db.collection<TelemetryPointDoc>('telemetry_points');
  const assignments = db.collection<ResponderAssignmentDoc>('responder_assignments');
  const journeys = db.collection<SafeJourneyDoc>('safe_journeys');
  const externalContacts = db.collection<ExternalContactDoc>('external_contacts');
  const auditLogs = db.collection<AuditLogDoc>('audit_logs');

  await Promise.all([
    users.createIndex({ email: 1 }, { unique: true }),
    trustedContacts.createIndex({ owner_user_id: 1, contact_user_id: 1 }, { unique: true }),
    externalContacts.createIndex({ owner_user_id: 1 }),
    incidents.createIndex({ code: 1 }, { unique: true }),
    sosSessions.createIndex({ user_id: 1, status: 1 }),
    telemetry.createIndex({ sos_session_id: 1, recorded_at: -1 }),
    assignments.createIndex({ sos_session_id: 1, responder_user_id: 1 }, { unique: true }),
    assignments.createIndex({ responder_user_id: 1 }),
    journeys.createIndex({ user_id: 1, status: 1 }),
    auditLogs.createIndex({ sos_session_id: 1, created_at: -1 }),
  ]);

  const userCount = await users.countDocuments();
  if (userCount === 0) {
    const passwordHash = await bcrypt.hash('demo1234', 10);
    const now = new Date();
    const seedUsers: UserDoc[] = [
      {
        _id: '11111111-1111-4111-8111-111111111101',
        id: '11111111-1111-4111-8111-111111111101',
        email: 'aarav@demo.pulse',
        password_hash: passwordHash,
        full_name: 'Aarav Mehta',
        phone: '+91-98450-11001',
        role: 'citizen',
        avatar_color: '#ef4444',
        last_lat: 15.3647,
        last_lng: 75.124,
        created_at: now,
      },
      {
        _id: '11111111-1111-4111-8111-111111111102',
        id: '11111111-1111-4111-8111-111111111102',
        email: 'diya@demo.pulse',
        password_hash: passwordHash,
        full_name: 'Diya Kulkarni',
        phone: '+91-98450-11002',
        role: 'citizen',
        avatar_color: '#f97316',
        last_lat: 15.3659,
        last_lng: 75.1251,
        created_at: now,
      },
      {
        _id: '22222222-2222-4222-8222-222222222201',
        id: '22222222-2222-4222-8222-222222222201',
        email: 'priya@demo.pulse',
        password_hash: passwordHash,
        full_name: 'Priya Nair',
        phone: '+91-98450-22001',
        role: 'responder',
        avatar_color: '#3b82f6',
        last_lat: 15.3712,
        last_lng: 75.131,
        created_at: now,
      },
      {
        _id: '22222222-2222-4222-8222-222222222202',
        id: '22222222-2222-4222-8222-222222222202',
        email: 'rohan@demo.pulse',
        password_hash: passwordHash,
        full_name: 'Rohan Desai',
        phone: '+91-98450-22002',
        role: 'responder',
        avatar_color: '#10b981',
        last_lat: 15.3598,
        last_lng: 75.1195,
        created_at: now,
      },
      {
        _id: '22222222-2222-4222-8222-222222222203',
        id: '22222222-2222-4222-8222-222222222203',
        email: 'vikram@demo.pulse',
        password_hash: passwordHash,
        full_name: 'Vikram Rao (Secondary)',
        phone: '+91-98450-22003',
        role: 'responder',
        avatar_color: '#a855f7',
        last_lat: 15.369,
        last_lng: 75.118,
        created_at: now,
      },
      {
        _id: '33333333-3333-4333-8333-333333333301',
        id: '33333333-3333-4333-8333-333333333301',
        email: 'coordinator@demo.pulse',
        password_hash: passwordHash,
        full_name: 'Campus Safety Dispatch',
        phone: '+91-98450-33001',
        role: 'coordinator',
        avatar_color: '#eab308',
        last_lat: 15.3645,
        last_lng: 75.1235,
        created_at: now,
      },
    ];
    await users.insertMany(seedUsers);

    const seedContacts: TrustedContactDoc[] = [
      {
        _id: randomUUID(),
        id: '',
        owner_user_id: '11111111-1111-4111-8111-111111111101',
        contact_user_id: '22222222-2222-4222-8222-222222222201',
        tier: 'primary' as const,
        relationship: 'Sister / Primary Contact',
        override_phone: null,
        created_at: now,
      },
      {
        _id: randomUUID(),
        id: '',
        owner_user_id: '11111111-1111-4111-8111-111111111101',
        contact_user_id: '22222222-2222-4222-8222-222222222203',
        tier: 'secondary' as const,
        relationship: 'Campus Warden / Secondary',
        override_phone: null,
        created_at: now,
      },
      {
        _id: randomUUID(),
        id: '',
        owner_user_id: '11111111-1111-4111-8111-111111111102',
        contact_user_id: '22222222-2222-4222-8222-222222222202',
        tier: 'primary' as const,
        relationship: 'Close Friend / Primary',
        override_phone: null,
        created_at: now,
      },
      {
        _id: randomUUID(),
        id: '',
        owner_user_id: '11111111-1111-4111-8111-111111111102',
        contact_user_id: '22222222-2222-4222-8222-222222222203',
        tier: 'secondary' as const,
        relationship: 'Campus Warden / Secondary',
        override_phone: null,
        created_at: now,
      },
    ].map((c): TrustedContactDoc => ({ ...c, id: c._id }));

    await trustedContacts.insertMany(seedContacts);
  }
}
