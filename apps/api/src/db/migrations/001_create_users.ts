import { sql, type Kysely } from 'kysely'

export async function up(db: Kysely<unknown>) {
  await sql`
    create function set_updated_at() returns trigger language plpgsql as $$
    begin
      new.updated_at = statement_timestamp();
      return new;
    end;
    $$;

    create table users (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      email text not null,
      password_hash text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create unique index users_email_idx on users (lower(email));

    create trigger users_updated_at before update on users
      for each row execute function set_updated_at();
  `.execute(db)
}

export async function down(db: Kysely<unknown>) {
  await sql`drop table users`.execute(db)
  await sql`drop function set_updated_at()`.execute(db)
}
