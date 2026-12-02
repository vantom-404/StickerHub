# StickerHub — Operations Notes

Short, factual runbook notes for the live deployment. No code lives here;
these notes only document how to operate what is already deployed.

## Changing a user's role (admin / member)

**Use the app, not SQL.** Role changes go through the Worker admin action
`adminSetUserRole` (Admin Dashboard → user → promote/demote). That is the
only supported path.

**Do not run a plain `UPDATE profiles SET role = ...` in the SQL Editor.**
It is rejected by the S1 guard trigger
(`trg_profiles_guard_privileged_columns` on `public.profiles`,
`deploy/supabase-security-v18.sql`):

> `role/banned changes require admin`

The trigger fires on every `UPDATE` that changes `role`, `banned`, or
`ban_reason`, and only lets the change through when `auth.role()` is
`service_role`.

## SQL Editor workaround (when a role must be changed by hand)

The SQL Editor runs as `postgres` with no JWT, so `auth.role()` is not
`service_role` and the guard blocks the update. Set the JWT role claim
for the transaction, then run the `UPDATE` inside the same transaction:

```sql
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.profiles set role = 'admin' where id = '<user-uuid>';
commit;
```

(`set_config(..., true)` is transaction-local: the claim applies only
until `commit`/`rollback`.)

The migration file also documents disabling the trigger around the update
as an alternative; the `set_config` form above is preferred because the
guard stays enabled throughout.

## What the guard does — and does not do

- **Its real job is intact:** an app user cannot self-promote (or ban/unban
  anyone) through the REST API, because their JWT role is `authenticated`,
  never `service_role`. The guard is what enforces that.
- **SQL-Editor bypass is inherent:** anyone with SQL Editor access can run
  the `set_config` trick above (or disable the trigger). That is not a hole
  in the guard — it is a property of having direct database access. Keep
  SQL Editor access limited to the owner.
