"""Rehearse native Shifts on an isolated schema-only WebOS restore with fictional rows."""

import os
from secrets import token_urlsafe
from uuid import uuid4
from service import connection, operate
from training import start
import json

with connection() as db:
    name = db.execute("SELECT current_database() AS name").fetchone()["name"]
    if name != "webos_police_schema":
        raise ValueError("Use the dedicated schema-only rehearsal database.")
    ids = [uuid4() for _ in range(9)]
    org, scope, item, board, patrol, session, nonce, guard_id, relief_id = ids
    guard, relief = "user:" + str(guard_id), "user:" + str(relief_id)
    for actor in [relief, "party:" + str(org)]:
        db.execute("INSERT INTO webos_identity.subject VALUES (%s)", (actor,))
    db.execute(
        "INSERT INTO webos_management.am_mail_setting VALUES ('mailbox'),('receive_external') ON CONFLICT DO NOTHING"
    )
    db.execute(
        "INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES (%s,%s,%s,0)",
        (guard, "qa" + guard_id.hex[:16], "unusable-rehearsal-hash"),
    )
    x, y = token_urlsafe(32), token_urlsafe(32)
    db.execute(
        "INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,extract(epoch from now())::bigint+3600,%s,%s)",
        (token_urlsafe(32), session, guard, x, y),
    )
    db.execute("INSERT INTO webos_files.home VALUES (%s,'ready',true,0)", (guard,))
    db.execute(
        "INSERT INTO webos_files.home_permission VALUES (%s,'create',true)", (guard,)
    )
    db.execute("INSERT INTO webos_files.app_preview VALUES ('shifts',%s)", (guard,))
    db.execute("INSERT INTO webos_teams.business VALUES (%s,'Training campus')", (org,))
    db.execute(
        "INSERT INTO webos_business.workspace(business,provisioner) VALUES (%s,%s)",
        (org, guard),
    )
    db.execute("INSERT INTO webos_business.scope VALUES (%s,%s,'Campus')", (org, scope))
    db.execute("INSERT INTO webos_teams.member VALUES (%s,%s,'worker')", (org, guard))
    db.execute("INSERT INTO webos_files.item VALUES (%s,%s,false)", (guard, item))
    digest = db.execute(
        "INSERT INTO webos_files.content(bytes) VALUES (%s) RETURNING digest",
        (patrol.bytes,),
    ).fetchone()["digest"]
    db.execute(
        "INSERT INTO webos_files.revision(subject,id,ordinal,digest) VALUES (%s,%s,1,%s)",
        (guard, item, digest),
    )
    rev = db.execute(
        "INSERT INTO webos_exchange.file_revision(owner_subject,item,ordinal) VALUES (%s,%s,1) ON CONFLICT(owner_subject,item,ordinal) DO UPDATE SET ordinal=1 RETURNING revision",
        (guard, item),
    ).fetchone()["revision"]
    db.execute(
        "INSERT INTO webos_shifts.staffing_board VALUES (%s,%s,%s,%s,%s,'library','Library','UTC',date_trunc('week',now())::date)",
        (board, guard, item, org, scope),
    )
    db.execute(
        "INSERT INTO webos_shifts.staffing_publication VALUES (%s,1,%s,%s)",
        (board, rev, guard),
    )
    db.execute(
        """INSERT INTO webos_shifts.patrol_run VALUES
    (%s,%s,1,%s,1,'morning','relief',%s,%s,'Library','Inspect bicycle rack',now()-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',%s,'campus','library',%s,'campus','Library','Rack')""",
        (patrol, board, board, guard, relief, rev, rev),
    )
    db.execute(
        "INSERT INTO webos_shifts.patrol_round VALUES (%s,1,now(),'Library east rack')",
        (patrol,),
    )
    for key, value in dict(
        subject=guard, session=str(session), key_x=x, key_y=y
    ).items():
        db.execute("SELECT set_config(%s,%s,true)", ("webos_files." + key, value))
    observed = db.execute(
        """SELECT webos_shifts.patrol_observe(%s,1,%s,(now()-interval '1 minute') AT TIME ZONE 'UTC','Cut lock at library east rack') AS receipt""",
        (patrol, nonce),
    ).fetchone()["receipt"]
    assert observed["id"] == str(nonce)
    ex, seats = start(db, "Campus", "Native Shifts handoff")
    db.execute("INSERT INTO enrolled_round VALUES (%s,'Guard Lane',%s,1)", (ex, patrol))
operate(
    seats["Guard Lane"],
    dict(action="Import signed round", patrol=str(patrol), round_no=1),
)
s = operate(seats["Desk A"], dict(action="Read"))["sources"][0]
assert (
    s["author"] == guard
    and s["observation"] == nonce
    and str(s["at"])
    and s["statement"] == "Cut lock at library east rack"
)
call = operate(
    seats["Desk A"],
    dict(
        action="Open call",
        title="Bicycle theft",
        location="East rack",
        source=str(s["id"]),
    ),
)
report = operate(
    seats["Officer Lee"],
    dict(action="Start report", title="Campus bicycle theft", call=call["id"]),
)
print(
    "PASS native patrol_observe → enrolled round → dispatch call",
    call["id"],
    "→ case",
    report["id"],
)

# Optional private roster for the separate multi-browser replay on the same restore.
if os.environ.get("POLICE_NEW_SEATS"):
    with connection() as db:
        session_id, roster = start(db, "Campus", "Campus patrol · east library")
        db.execute(
            "INSERT INTO enrolled_round VALUES (%s,'Guard Lane',%s,1)",
            (session_id, patrol),
        )
    with os.fdopen(
        os.open(
            os.environ["POLICE_NEW_SEATS"], os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600
        ),
        "w",
    ) as f:
        json.dump(roster, f, indent=2)
