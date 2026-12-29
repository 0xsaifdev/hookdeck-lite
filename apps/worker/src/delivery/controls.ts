import type { Redis } from 'ioredis'
import { sql, type Kysely } from 'kysely'
import type { Database } from '../../../api/src/db/schema.ts'

export type TakeToken = (workspace: string, destination: string, rate: number) => Promise<boolean>

// Store millionths of a token. Redis TIME gives all worker processes the same clock.
// A full bucket holds one second of credit. Expired idle buckets are already full.
const bucket = `
  local t = redis.call('TIME')
  local now = tonumber(t[1]) * 1000000 + tonumber(t[2])
  local state = redis.call('HMGET', KEYS[1], 'credit', 'last')
  local rate = tonumber(ARGV[1])
  local capacity = rate * 1000000
  local last = tonumber(state[2]) or now
  local credit = math.min(capacity, (tonumber(state[1]) or capacity) + math.max(0, now - last) * rate)
  local allowed = 0
  if credit >= 1000000 then
    credit = credit - 1000000
    allowed = 1
  end
  redis.call('HSET', KEYS[1], 'credit', credit, 'last', math.max(now, last))
  redis.call('PEXPIRE', KEYS[1], 2000)
  return allowed
`

export function tokenBucket(redis: Redis): TakeToken {
  return async (workspace, destination, rate) =>
    await redis.eval(bucket, 1, `delivery:rate:${workspace}:${destination}`, rate) === 1
}

type Claim = {
  destination_id: string
  circuit_epoch: string
  circuit_open_until: Date | null
  lease: string
}

// Called inside the attempt transaction. Opening the circuit changes its epoch,
// fencing off results from requests that were already in flight at the threshold.
export async function recordOutcome(tx: Kysely<Database>, workspace: string, job: Claim, success: boolean) {
  const target = tx.updateTable('destinations')
    .where('workspace_id', '=', workspace).where('id', '=', job.destination_id)
    .where('circuit_epoch', '=', job.circuit_epoch)
    .where('deleted_at', 'is', null)
  const current = job.circuit_open_until
    ? target.where('probe_lease_id', '=', job.lease)
    : target.where('circuit_open_until', 'is', null)

  if (success) {
    await current.set({
      consecutive_failures: 0, circuit_open_until: null, probe_lease_id: null, probe_until: null,
    }).execute()
    return
  }

  await current.set({
    consecutive_failures: sql<number>`consecutive_failures + 1`,
    circuit_open_until: sql<Date | null>`case when consecutive_failures + 1 >= 20
      then clock_timestamp() + interval '5 minutes' end`,
    circuit_epoch: sql<string>`case when consecutive_failures + 1 >= 20 then gen_random_uuid() else circuit_epoch end`,
    probe_lease_id: null, probe_until: null,
  }).execute()
}
