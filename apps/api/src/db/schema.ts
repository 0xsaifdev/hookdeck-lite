import type { Generated, GeneratedAlways } from 'kysely'

export type DeliveryStatus = 'queued' | 'delivering' | 'retrying' | 'delivered' | 'dead'
export type EventStatus = DeliveryStatus | 'received' | 'partially_delivered'

export interface UsersTable {
  id: Generated<string>
  name: string
  email: string
  password_hash: string
  created_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
}

export interface WorkspacesTable {
  id: Generated<string>
  name: string
  retention_days: Generated<number>
  metadata_retention_days: Generated<number>
  created_by: string
  created_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
}

export interface MembershipsTable {
  workspace_id: string
  user_id: string
  role: 'owner' | 'member'
  created_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
}

export interface ApiKeysTable {
  id: Generated<string>
  workspace_id: string
  name: string
  key_prefix: string
  key_hash: string
  created_by: string
  last_used_at: Date | null
  expires_at: Date | null
  revoked_at: Date | null
  created_at: Generated<Date>
}

export interface SourcesTable {
  id: Generated<string>
  workspace_id: string
  name: string
  secret_encrypted: Buffer
  previous_secret_encrypted: Buffer | null
  previous_secret_expires_at: Date | null
  secret_rotated_at: Date | null
  enabled: Generated<boolean>
  created_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
  deleted_at: Date | null
}

export interface DestinationsTable {
  signing_nonce: Generated<string>
  rate_limit_per_second: Generated<number>
  consecutive_failures: Generated<number>
  circuit_epoch: Generated<string>
  circuit_open_until: Date | null
  probe_lease_id: string | null
  probe_until: Date | null
  id: Generated<string>
  workspace_id: string
  name: string
  url: string
  timeout_ms: Generated<number>
  max_attempts: Generated<number>
  paused: Generated<boolean>
  created_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
  deleted_at: Date | null
}

export interface SourceDestinationsTable {
  workspace_id: string
  source_id: string
  destination_id: string
  created_at: Generated<Date>
}

export interface EventsTable {
  id: Generated<string>
  workspace_id: string
  source_id: string
  sender_event_id: string | null
  headers: Record<string, string | string[]> | null
  body: Buffer | null
  content_type: string | null
  payload_size_bytes: number
  status: Generated<EventStatus>
  received_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
  payload_deleted_at: Date | null
}

export interface DeliveriesTable {
  lease_id: string | null
  lease_until: Date | null
  id: Generated<string>
  workspace_id: string
  event_id: string
  destination_id: string
  replay_of_id: string | null
  status: Generated<DeliveryStatus>
  attempt_count: Generated<number>
  max_attempts: Generated<number>
  next_attempt_at: Generated<Date | null>
  last_attempt_at: Date | null
  delivered_at: Date | null
  dead_at: Date | null
  created_at: Generated<Date>
  updated_at: GeneratedAlways<Date>
}

export interface DeliveryAttemptsTable {
  id: Generated<string>
  workspace_id: string
  delivery_id: string
  attempt_no: number
  status_code: number | null
  error: string | null
  duration_ms: number
  attempted_at: Generated<Date>
}

export interface Database {
  workspace_invitations: Pick<MembershipsTable, 'workspace_id' | 'user_id' | 'created_at'> & { id: Generated<string> }
  users: UsersTable
  workspaces: WorkspacesTable
  memberships: MembershipsTable
  api_keys: ApiKeysTable
  sources: SourcesTable
  destinations: DestinationsTable
  source_destinations: SourceDestinationsTable
  events: EventsTable
  deliveries: DeliveriesTable
  delivery_attempts: DeliveryAttemptsTable
}
