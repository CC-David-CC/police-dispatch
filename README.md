# WebOS Police Dispatch

## Finding your desk

Open **Apps → Public Safety → Police Dispatch**. Guests can open
**Account options** to sign in, or choose **Public Safety Portal** for a
community report or receipt. After signing in, reopen the app. Your
agency administrator assigns access. **Retry** requests the desk list
again after a failed lookup. If the list loads successfully but you have
no assignments, check the signed-in account and use **Check again**
after your administrator grants access.

Choose a named desk under **My desks** and check its duty status.
Training exercises are separate from your assignments. If you need to
decide which account to give your administrator, **Show my WebOS account
ID** reveals the ID only when requested. A failed lookup no longer sends
you into a training seat. The shared workspace checks for unsaved edits
before refreshing or changing selections.

## Browser checks on December 13, 2026

| Chromium 141 renderer | CSS viewport widths | Access and recovery |
| --- | --- | --- |
| Intel UHD Graphics 620 via Mesa | 390 and 1366 | Passed |
| SwiftShader software rendering | 390, 820 and 1366 | Passed |

The packaged desktop opened the sign-in form and Portal, handled a
simulated service outage and reopened with an unassigned account.
These tasks work in software. The tests checked the WebGL renderer and
emulated touch on narrow screens.

Dispatcher shift handoff and live incident handling still need a paired
training exercise. The shared workspace tests cover cancelled refreshes
and selection changes with unsaved edits.

The access checks used simulated accounts and service responses. They
do not establish live staff access, physical phone support or delegated
command coverage. Run `node --test tests/workspace.test.mjs` for regression tests.

Police Dispatch and [Police Records](https://github.com/CC-David-CC/police-records) share a PostgreSQL training service. Both apps launch from **Apps → Public Safety**. On the paired local training desktop, signed-in users open Dispatch as the dispatcher and Records as the officer. An imported observation appears on the board immediately. Its call intake uses the original statement and location. The **Write officer report** action carries the selected call to Records.

Each exercise has its own roster and independent campus or municipal units. An instructor starts a fresh exercise and distributes its seat codes. Participants join from separate browser profiles. The desk records calls, caller statements, corrected locations, assignments, unit status, handoffs and dispositions. Open boards refresh every five seconds while idle. Refresh also pulls changes on demand.

## Install on a staging desktop

Check out the two repositories as sibling directories named `police-dispatch` and `police-records`. Use PostgreSQL 16, Python with psycopg 3, aiohttp for the rehearsal proxy, and a built WebOS viewer with the desktop v2 app catalog. The staging desktop was assembled against WebOS revision `1cf24dad6152bd736e208028471e85b3454ccba7`.

Install the service dependency with `python -m pip install -r police-dispatch/requirements.txt`. The WebOS development backend environment already supplies aiohttp for the proxy.

From the parent of both checkouts, set `POLICE_DSN` to a disposable staging database. Use its migration owner for schema installation. For an empty rehearsal database run the following first. An existing WebOS staging database supplies these source relations itself.

```sh
psql "$POLICE_DSN" -X -1 -v ON_ERROR_STOP=1 -f police-dispatch/rehearsal/source_fixture.sql
```

Install both schemas together. Grant the dedicated training backend role access using the grants file. Use the resulting limited role in the HTTP service DSN. The fixture supplies a test-only guard observation function. When using a limited backend role on the fixture, have the fixture owner execute the last two fixture grant statements below.

```sh
psql "$POLICE_DSN" -X -1 -v ON_ERROR_STOP=1 -f police-dispatch/schema.sql -f police-records/schema.sql
psql "$POLICE_DSN" -X -1 -v ON_ERROR_STOP=1 -v police_role=police_training_app -f police-dispatch/grants.psql
# Synthetic fixture database only
psql "$POLICE_DSN" -c 'GRANT USAGE ON SCHEMA police_rehearsal TO police_training_app; GRANT INSERT ON police.source TO police_training_app'
psql "$POLICE_DSN" -c "ALTER FUNCTION police_rehearsal.observe(text,text) SECURITY DEFINER; ALTER FUNCTION police_rehearsal.observe(text,text) SET search_path='pg_catalog'"
export PYTHONPATH="$PWD/police-dispatch:$PWD/police-records"
umask 077
python police-dispatch/rehearsal/exercise.py Campus 'Library bicycle theft' > /tmp/police-training-seats.json
python police-dispatch/service.py
```

Create the desktop in a fresh directory on the same filesystem as the viewer. The assembly hardlinks assets and replaces modified catalog and launcher files in the new directory. Start the usual WebOS development backend with its configured packages, an empty private state directory, and these arguments. Start the proxy in a second shell.

```sh
python police-dispatch/rehearsal/desktop.py "$WEBOS_VIEWER" "$STAGE/public" police-records
python "$WEBOS/scripts/run_development.py" --public-root "$STAGE/public" --private-root "$STAGE/private" --port 18483 --origin http://127.0.0.1:18481
python police-dispatch/rehearsal/gateway.py
```

Open http://127.0.0.1:18481. The gateway routes the police API to loopback port 18480 and the existing desktop and Files API to 18483. Keep issued seat codes private. They grant access to fictional exercise data until the seats are retired. This loopback service uses training seat credentials. An agency deployment needs account-bound admission, source disclosure policy, and an agency-specific retention decision.

## Reproduce the exercises

1. Join Dispatch as Guard Lane and file the fictional bicycle-rack observation. Join as Desk A in a separate browser profile, choose that observation at intake, add two callers, correct the location and assign two units. Desk B can reload the same queue. Each officer can change their assigned unit status.
2. As Officer Lee, open Records, select the call, create a report, add parties and property, and save a draft. Reload and submit it. As Sgt Ellis, return it with a correction. Resubmit, approve, and add a supplement. Use the linked call button to inspect the originating timeline.
3. As Clerk Vale, copy the submitted narrative into the public extract. Select private text and click **Redact selected text**. Prepare the release, inspect the preview, save to WebOS Files, and open the TXT. The release records the revision and any source photos consulted. The TXT contains only the reviewed extract.
4. As Instructor in Dispatch, launch a new municipal exercise and distribute its new codes. Open a found-property walk-in in Records and close a separate duplicate call in Dispatch. Check that the campus and municipal histories remain independent.

On a disposable source fixture, run `python police-dispatch/rehearsal/qualify.py` as the fixture owner for database concurrency, permission, source-link and revision checks. For the Chromium replay install puppeteer-core in the dispatch checkout, set `CHROMIUM` to the executable, and set `POLICE_SEATS` to a freshly issued campus roster file. Run `node police-dispatch/rehearsal/desktop-demo.mjs` from a private evidence directory. It writes two screenshots and checks the exported bytes through Files.

## Existing security records

WebOS Shifts owns the patrol round and the signed observation. Native Shifts uses `patrol-observe` to authorize the guard and validate the round and observation time. An exercise operator can enroll an authorized fictional round at creation using `--round PATROL_UUID ORDINAL`. The guard uses **Import signed round** after filing in Shifts. Dispatch looks up the observation by that enrolled round, preserves its source author and time, and admits a single reference on retry. An operator may alternatively seed one approved fictional source using `--incident UUID` or `--observation UUID`. The user-facing intake dropdown only lists admitted sources. The local synthetic source fixture substitutes for the native signed guard workflow during browser rehearsals.

Help Desk owns incident statements, incident photos and their original file revisions. Its release operation creates a client exchange offer under Help Desk business rules. Police Records produces a separate training release under its case review rules. Existing account audit records stay with account management.

## Relational review

Every exercise-scoped relationship includes its exercise key. The actor and unit labels are exercise-local identifiers. Both scenario profiles use the same tables.

| Relation | Candidate key used | Fact |
|---|---|---|
| exercise, seat, unit | Exercise ID, exercise + actor, exercise + unit respectively | A scenario instance, one assigned seat with a unique credential digest, one unit's officer |
| enrolled_round, source | Exercise + patrol + round, exercise + source ID | One authorized guard for a round, one admitted incident or observation. A source identifier of either kind is unique within its exercise. |
| call | Exercise + call number | Intake complaint and optional originating source. The unique source link makes repeated handoff idempotent. |
| event, caller | Exercise + event ID | One attributed and timed action. A caller name belongs to the specific statement event. |
| assignment | Exercise + call + unit | Current disposition of that unit on that call. A partial unique index prevents two active calls for the same unit. |

The independent multivalued facts for a call are its statements and its assignments. Neither table carries the other's key. Review the Records schema for the analogous decomposition of parties, property, revisions and release evidence. The board, search, and debrief combine these relations at read time. Domain writes execute transactionally under an exercise-scoped lock.

For the native Shifts rehearsal, restore the WebOS schema without data to an isolated database named `webos_police_schema`, then install the two police migrations and grants. As that rehearsal database owner, run `python police-dispatch/rehearsal/native-round.py`. It provisions fictional roster and session fixtures and files an observation through the original PostgreSQL `patrol_observe` operation. Setting `POLICE_NEW_SEATS` to a new private file also issues a fresh exercise for the browser replay. Point the loopback training gateway at this database under its limited role. The guard selects **Import signed round** in the replay. Native source permissions remain in place. An operator enrolls the specific round before the import function can disclose it to the exercise.

To enable direct desktop entry for one shared fictional exercise, set `POLICE_TRAINING_ROSTER` to its private roster file in both backend processes. Launch the desktop backend via `python police-dispatch/rehearsal/desktop_service.py "$WEBOS/scripts/run_development.py" ...` with its usual arguments. This explicitly grants all signed-in staging users the dispatcher and officer desks in that exercise. Participants already admitted to the same shared exercise may switch between these two roles. Other exercises keep their assigned roles. The training identities appear as Desk A and Officer Lee in the timeline.

## Named agency desks

The operational gateway resolves the WebOS account ID on every request. Each agency has a mode (operational or training), staff roster, units and its own incident history. In Dispatch, select your agency under **My desks**, then **Start shift**. The field desk shows the officer's calls. Dispatchers use the Intake view to review requests and link duplicates, and Shift handover to transfer outstanding work. Records uses the same shift and account identity.

The service accepts space-separated registered subject IDs in `POLICE_AGENCY_ADMINS`. A listed administrator can use **Provision an agency** in Dispatch. An unrostered user can find their account ID under **My desks**. An operator may also run `python provision.py roster.json` with a provisioning DSN. Both interfaces start with an empty incident history. Use a separate agency ID and named accounts when testing.

An example roster has this shape. Replace the example subject IDs with the actual WebOS account IDs before provisioning.

```json
{
  "exercise": "3753f21a-ffc5-4ca3-99f0-51158072e807",
  "name": "East District",
  "mode": "training",
  "profile": "District patrol",
  "staff": [
    {"subject": "dispatcher-account-id", "actor": "Day Desk", "role": "dispatcher"},
    {"subject": "officer-account-id", "actor": "Patrol Officer", "role": "officer"}
  ],
  "units": [{"name": "District 1", "officer": "Patrol Officer"}]
}
```

### Published dispatch coverage

An agency administrator who manages a staffing board in Shifts can open **Dispatch coverage from Shifts**, link the published week to a jurisdiction and enter the dispatch duty exactly as published. The handover view reads that duty's scheduled slot and the named dispatcher's actual desk status. At the end of a covered dispatch shift, one contiguous relief slot generates a handover for outstanding incidents. The incoming dispatcher starts their desk shift and accepts it. A changed publication resolves the same slot to its current worker. An uncovered, ambiguous or unavailable roster leaves responsibility visible for Dispatch. A dispatcher can take responsibility for an uncovered incident with a recorded reason.

Apply `incident_responsibility.sql`, `coverage.sql`, `scheduled_relief.sql` and `coverage_grants.psql` in order after the agency and handover migrations. The staffing integration requires the WorldOS Shifts published-roster schema. The PostgreSQL boundary exercise in `rehearsal/coverage-source.py` checks two native publication editions in a rolled-back training transaction. The parent desktop test covers a manually accepted handover and the incoming desk's outstanding action.
