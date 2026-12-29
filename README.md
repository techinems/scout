# Scout

Mission support portal for tactical EMS (TEMS) teams: mission planning
(meet/brief/staging/target locations, crews, personnel, vehicles), a facility
directory (trauma centers, hospitals, vet hospitals, aeromedical bases, …),
crew status tracking with push notifications, and a one-tap **med plan** — the
closest facility of every category from the target, traffic-aware at go-time,
with aeromedical request→landing estimates and DDM landing-zone coordinates,
formatted as a note a team member can save to their phone.

Built with Next.js (App Router), Prisma 7 + PostgreSQL, and Tailwind v4.

## Local development

```bash
cp .env.example .env          # defaults work out of the box
docker compose up -d          # local Postgres on :5434
npm ci
npx prisma migrate deploy
SEED_DEMO_DATA=true npx tsx prisma/seed.ts
npm run dev
```

With `AUTH_DISABLED="true"` in `.env` you are signed in as a synthetic admin —
no Keycloak needed. Without a `GOOGLE_MAPS_API_KEY`, geocoding falls back to
manual coordinate entry, address fields lose autocomplete (they stay plain
text inputs), and the med plan uses clearly-labeled straight-line distances.

The server key needs the **Geocoding API**, **Routes API** and **Places API
(New)** enabled; the browser key (LZ / staging map pickers) needs the **Maps JavaScript
API**.

## Branding / localization

Every agency-specific setting (app name, unit line, agencies, timezone, map
center, address lookup region, aeromedical response assumptions) is an
optional environment variable read at runtime, so the same image works for any
deployment: set them in Coolify (or `.env` locally) and restart. Unset
variables fall back to generic defaults. `.env.example` lists them all.

For example, to bias address suggestions toward Massachusetts and open the LZ
map over Worcester:

```bash
MAP_CENTER="42.27,-71.80,9"                    # lat,lng,zoom
ADDRESS_BIAS="41.18,-73.51,42.89,-69.86"       # south,west,north,east
ADDRESS_BIAS_RESTRICT="false"
```

`ADDRESS_BIAS` ranks addresses inside the box first; set
`ADDRESS_BIAS_RESTRICT="true"` to suggest only addresses inside it. Malformed
values are ignored with a warning in the server log.

## Municipality notes and the med plan

**Municipalities** keeps what the team knows about a town: notes, and its Local
EMS service and dispatch phone. They appear while a target address in that town is
being entered and on the mission page, where the Local EMS details can be
copied to the mission. Anyone who can view missions can read them. Changing
them takes the **Add & edit municipality notes** permission, which only
Administrator has to begin with.

The Local EMS service entered on a mission is saved for its target's town. That
fills in a town that has none for anyone who can edit missions; replacing a
saved one takes the same permission. Points of contact stay on the mission.

A town is recognized by its name and state in the target's address, so save it
the way addresses there are written. A village with its own postal name needs
its own entry. To print the notes in the med plan, put `{{townNotes}}` in the
template.

**Generate** first asks for anything the template prints that the mission
doesn't have. Fields left blank are remembered for that mission and can be
reviewed from the med plan card. A listed trauma center below Level I is marked
"not Level I" in the plan, and the card names the closest Level I.

Regenerating reuses the last plan's drive times instead of calling Google again.
New ones are fetched when the target or Local EMS staging moves more than
400 m, the go-time changes by 30 minutes or more, or a facility is added or moved.
**Refresh times** on the med plan card fetches them on demand.

## Authentication & authorization

- **Authentication**: OIDC against Keycloak (`KEYCLOAK_ISSUER` discovery URL).
  Only accounts holding the `KEYCLOAK_REQUIRED_ROLE` realm role
  (default `scout-access`) can enter.
- **Authorization**: roles and 1-to-N permissions live in Scout's own
  database, managed from **Administration** in the app. Emails listed in
  `ADMIN_EMAILS` receive the Administrator role on first login.
- People are matched by their Keycloak user ID (`sub`), never by email. A
  login whose address already belongs to a user with a different `sub` is
  refused. If you have moved to a new realm, so everyone's `sub` has changed,
  clear the old ones (`UPDATE "User" SET sub = NULL`) and each person gets
  their account back at their next sign-in. That works only while the Userman
  integration is off.
- `AUTH_DISABLED=true` bypasses sign-in for local development only.

Keycloak client settings: confidential client, standard flow, redirect URI
`{APP_URL}/api/auth/callback`, post-logout redirect `{APP_URL}/login`.

## Userman integration

Optional. Userman is a separate roster and access hub that can create,
update and deactivate Scout's users and set their roles. Without the settings
below, none of this applies and `/api/userman/v1` answers 401.

| Setting | Default | |
| --- | --- | --- |
| `USERMAN_ENABLED` | off | `true` turns the integration on. |
| `USERMAN_LOGIN_POLICY` | `legacy` | `strict` stops sign-in from creating users. |
| `USERMAN_PROVISIONER_ROLE` | `userman-provisioner` | Realm role the caller must hold. |
| `USERMAN_PRIMARY_DOMAIN` | none | Email domain of people who belong in Userman. |

Calls need a client-credentials token from the realm in `KEYCLOAK_ISSUER`,
from a service account holding the provisioner role. Session cookies and
`AUTH_DISABLED` don't count.

**What Userman writes.** On the users it manages: name, phone, email, badge
number, roles, whether they are active, and whether they are on the roster
(the `person` grant). Scout shows those read-only. A roster entry's callsign,
title and agency stay Scout's, and so do entries for people outside Userman.
Nobody is ever deleted: people who leave are deactivated, which signs them out
at their next request.

**Roles.** Each role has a permanent key, made from its name when it is
created, and Userman grants roles by that key. Renaming a role is safe. Before
deleting one, remove it from every team in Userman, because pushes that name a
role Scout doesn't have are refused.

**Signing in.** Under `legacy`, anyone with `KEYCLOAK_REQUIRED_ROLE` still
gets a Scout user at first sign-in. Under `strict`, an unknown person gets an
access request instead, listed in **Administration**, where it can be approved
as a local user or rejected.

**Emergency access.** Anyone whose sign-in address is in `ADMIN_EMAILS` has
administrator permissions, and under `strict` can create the first
administrator. For a managed user this applies per request and is never
stored. It doesn't let a deactivated user in. Addresses come from Keycloak, so
don't let people change theirs there without verifying it.

**Before connecting**, run the report and fix what it lists, so nobody gets a
second roster entry. It only reads, and works in the production container too:

```bash
npx tsx scripts/userman-report.ts
```

**Duplicates.** If somebody ends up on the roster twice, use **Merge** on the
entry without a login account, in **Personnel**. Its missions move to the entry
you keep, and it is deleted. Two login accounts for one person are merged in
Userman instead.

**Turning it off** makes managed users editable in Scout again. Anyone Userman
deactivated stays deactivated until you set `"isActive"` on their `"User"` row
back to `true` in the database.

Provisioning changes, merges and access request decisions are recorded in the
`AuditEvent` table. A roster merge records what it deleted.

## Tests

```bash
npm test
```

The tests start a throwaway Postgres in Docker. To use a server you already
have, set `TEST_POSTGRES_URL` to a login that may create databases. Either
way they only touch databases they create, never the one in `.env`.

## Push notifications

Crew status changes notify everyone assigned to the mission via Web Push.
Generate VAPID keys once (`npx web-push generate-vapid-keys`), set the env
vars, and each user opts in per-device with the bell in the sidebar. On iOS
(16.4+) the app must be added to the home screen first. Roster entries are
linked to login accounts by email, or by Userman where it is connected; that
link routes the notifications.

## Deployment

```bash
cp scripts/secrets.env.example scripts/secrets.env   # fill in
./scripts/deploy.sh
```

The script builds a linux/amd64 image, pushes `latest` + git-SHA tags to
GHCR, and triggers a Coolify redeploy via its API. The container applies
migrations and the idempotent baseline seed on boot, then starts the
standalone server. Configure the runtime env (`.env.example` names every
variable) in Coolify.

## License

MIT © Tech in EMS, Inc.
