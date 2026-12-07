"""Deterministic dispatch operations checks on a disposable migrated PostgreSQL database."""

import os
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from dispatch import dispatch, dispatch_state


def rejected(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("unauthorized dispatch command accepted")


with psycopg.connect(os.environ["POLICE_DSN"], row_factory=dict_row,
                     options="-c search_path=police,pg_catalog") as db:
    with db.transaction(force_rollback=True):
        agency = db.execute(
            "INSERT INTO exercise(profile,name) VALUES ('Campus','Fictional dispatch test') RETURNING id"
        ).fetchone()["id"]
        db.execute("INSERT INTO agency VALUES (%s,'training')", (agency,))
        actors = {"Desk A": "dispatcher", "Desk B": "dispatcher", "Officer A": "officer", "Officer B": "officer"}
        for actor, role in actors.items():
            db.execute("INSERT INTO seat VALUES (%s,%s,%s,%s)", (agency, actor, role, uuid4().hex))
        db.execute("INSERT INTO unit VALUES (%s,'Unit A','Officer A')", (agency,))

        def act(actor, action, **data):
            return dispatch(db, {"exercise": agency, "actor": actor, "role": actors[actor],
                                 "mode": "training"}, action, data)

        first = act("Desk A", "Open call", title="Library bicycle", location="North rack")["id"]
        second = act("Officer A", "Open field incident", title="Found keys", location="Library",
                     detail="One key ring at the desk")["id"]
        act("Officer A", "Field update", call=second, detail="Logged with the desk")
        rejected(lambda: act("Officer B", "Field update", call=second, detail="Outside assigned calls"))
        act("Desk A", "Assign", call=first, unit="Unit A")
        assignment_conflict = act("Desk B", "Assign", call=second, unit="Unit A")["conflict"]
        assert assignment_conflict["call"] == first and assignment_conflict["currentState"] == "Assigned"

        offline = dict(call=first, unit="Unit A", expectedState="Assigned", state="Acknowledged", mutation=str(uuid4()))
        rejected(lambda: act("Officer B", "Unit status", **offline))
        accepted = act("Officer A", "Unit status", **offline)
        replay = act("Officer A", "Unit status", **offline)
        assert accepted["event"] == replay["event"] and replay["replayed"]
        rejected(lambda: act("Officer A", "Unit status", **{**offline, "state": "Cleared"}))
        stale = act("Officer A", "Unit status", **{**offline, "mutation": str(uuid4())})
        assert stale["conflict"]["currentState"] == "Acknowledged"

        handover = act("Desk A", "Send shift handover", recipient="Desk B", note="Confirm item collection")["id"]
        rejected(lambda: act("Desk A", "Accept shift handover", handover=handover))
        act("Desk B", "Accept shift handover", handover=handover)
        act("Desk B", "Accept shift handover", handover=handover)
        view = dispatch_state(db, {"exercise": agency, "actor": "Desk A", "role": "dispatcher"})
        snapshot = view["handovers"][0]
        assert snapshot["accepted_at"] and len(snapshot["open_calls"]) == 2
        assert snapshot["open_calls"][0]["units"] == [{"unit": "Unit A", "state": "Acknowledged"}]
        act("Desk B", "Location", call=first, detail="East rack")
        assert snapshot["open_calls"][0]["location"] == "North rack"

        intake = db.execute(
            """INSERT INTO intake(exercise,display_label,title,location,statement,source,mutation,payload_sha256)
               VALUES (%s,'Fictional reporter','Found umbrella','Library','Umbrella left by the door',
                       'training',%s,%s) RETURNING id""",
            (agency, uuid4(), bytes(32)),
        ).fetchone()["id"]
        db.execute(
            """INSERT INTO portal.followup(exercise,intake,mutation,payload_sha256,body)
               VALUES (%s,%s,%s,%s,'A blue umbrella')""",
            (agency, intake, uuid4(), bytes(32)),
        )
        db.execute(
            """INSERT INTO portal.attachment(exercise,intake,filename,mime,sha256,content)
               VALUES (%s,%s,'diagram.png','image/png',%s,%s)""",
            (agency, intake, bytes(32), b"synthetic fixture"),
        )
        reviewed = dict(intake=str(intake), outcome="accepted", resolution="Triage accepted.")
        rejected(lambda: act("Officer A", "Review intake", **reviewed))
        accepted = act("Desk A", "Review intake", **reviewed)
        assert accepted["id"] == act("Desk A", "Review intake", **reviewed)["id"]
        assert act("Desk B", "Review intake", **reviewed)["conflict"]["currentState"] == "accepted"
        updated = dispatch_state(db, {"exercise": agency, "actor": "Desk A", "role": "dispatcher"})
        reviewed_intake = updated["intakes"][0]
        assert reviewed_intake["call"] == accepted["id"] and reviewed_intake["reviewed_by"] == "Desk A"
        assert reviewed_intake["followups"][0]["body"] == "A blue umbrella"
        assert reviewed_intake["attachments"][0]["filename"] == "diagram.png"
        assert "content" not in reviewed_intake["attachments"][0]
        assert updated["handovers"][0]["open_calls"][0]["location"] == "North rack"
        for outcome, linked_call in (("duplicate", accepted["id"]), ("dismissed", None)):
            submission = db.execute(
                """INSERT INTO intake(exercise,title,location,statement,source,mutation,payload_sha256)
                   VALUES (%s,'Fictional follow-on','Library','A repeated note','training',%s,%s)
                   RETURNING id""",
                (agency, uuid4(), bytes(32)),
            ).fetchone()["id"]
            result = act("Desk A", "Review intake", intake=str(submission), outcome=outcome,
                         resolution="Recorded disposition.", call=linked_call)
            assert result["id"] == linked_call
            row = db.execute(
                "SELECT disposition,call FROM intake_review WHERE (exercise,intake)=(%s,%s)",
                (agency, submission),
            ).fetchone()
            assert row == {"disposition": outcome, "call": linked_call}
        print("Passed field, concurrent assignment conflict, idempotent status replay, handover and intake checks.")
