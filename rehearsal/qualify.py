"""Use only with the local synthetic source fixture. Creates two new disposable exercises."""

from concurrent.futures import ThreadPoolExecutor
from psycopg import IntegrityError
from service import connection, operate
from training import start

with connection() as db:
    school, seats = start(db, "Campus", "Qualification")
    town, others = start(db, "Municipal", "Walk-in")


def act(actor, action, **kwargs):
    return operate(seats[actor], dict(action=action, **kwargs))


def expect_denied(fn):
    try:
        fn()
    except (ValueError, IntegrityError, PermissionError):
        return
    raise AssertionError("Unexpected admission")


act("Guard Lane", "File observation", statement="Empty rack")
src = act("Desk A", "Read")["sources"][0]["id"]


def handoff(_):
    return act(
        "Desk A", "Open call", source=str(src), title="Theft", location="Library"
    )["id"]


with ThreadPoolExecutor(2) as pool:
    ids = list(pool.map(handoff, range(2)))
assert ids[0] == ids[1]
call = ids[0]
for who in ("Student", "Aide"):
    act("Desk A", "Caller statement", call=call, caller=who, statement="Saw a cut lock")
for unit in ("Campus 1", "Campus 2", "Campus 3"):
    act("Desk A", "Assign", call=call, unit=unit)
s = act("Desk B", "Read")
assert (
    len(s["assignments"]) == 3 and len([e for e in s["timeline"] if e["caller"]]) == 2
)
other = operate(others["Desk A"], {"action": "Read"})
assert not other["calls"] and not other["sources"]
expect_denied(
    lambda: operate(
        others["Desk A"],
        dict(action="Open call", source=str(src), title="Other", location="Gate"),
    )
)
expect_denied(
    lambda: act(
        "Officer Park", "Unit status", call=call, unit="Campus 1", state="Arrived"
    )
)
expect_denied(lambda: act("Desk A", "Close", call=call, disposition="Early"))
for unit in ("Campus 1", "Campus 2", "Campus 3"):
    act("Desk A", "Unit status", call=call, unit=unit, state="Cleared")
act("Desk B", "Close", call=call, disposition="Duplicate canceled")
assert not act("Desk A", "Read")["reports"]


def race(ref):
    try:
        act("Desk A", "Assign", call=ref, unit="Campus 1")
        return True
    except IntegrityError:
        return False


refs = [
    act("Desk A", "Open call", title="Test", location="Gate")["id"] for _ in range(2)
]
with ThreadPoolExecutor(2) as pool:
    assert sorted(pool.map(race, refs)) == [False, True]
walk = operate(others["Officer Lee"], dict(action="Start report", title="Found keys"))[
    "id"
]
operate(
    others["Officer Lee"],
    dict(action="Draft", report=walk, version=1, body="Keys left at desk"),
)
expect_denied(
    lambda: operate(
        others["Officer Lee"],
        dict(action="Draft", report=walk, version=1, body="Stale"),
    )
)
expect_denied(
    lambda: operate(
        others["Clerk Vale"],
        dict(
            action="Release",
            report=walk,
            version=2,
            recipient="Student",
            public_text="Draft",
        ),
    )
)
assert operate(others["Sgt Ellis"], {"action": "Read"})["reports"][0]["call"] is None
new = act("Instructor", "Start exercise", profile="Campus", name="Next group")["codes"]
assert not operate(new["Instructor"], {"action": "Read"})["calls"]
assert len(act("Instructor", "Read")["calls"]) == 3
print(
    "PASS concurrent patrol handoff, two callers / three units, unit assignment race, cross-exercise FK, unauthorized status, cancellation, walk-in, stale edit, draft release denial and fresh exercise isolation."
)

# The release records the precise source consulted and always exports only the clerk's extract.
with connection() as db:
    src = db.execute(
        "INSERT INTO webos_helpdesk.incident_case VALUES(gen_random_uuid(),'Found keyring','Guard Lane',now()) RETURNING id"
    ).fetchone()["id"]
    photo = db.execute(
        "INSERT INTO webos_helpdesk.incident_photo VALUES(gen_random_uuid(),%s,'keyring.jpg',12) RETURNING id",
        (src,),
    ).fetchone()["id"]
    mapped = db.execute(
        "INSERT INTO source(exercise,incident) VALUES(%s,%s) RETURNING id",
        (school, src),
    ).fetchone()["id"]
linked = act(
    "Desk A",
    "Open call",
    title="Found property",
    location="Library",
    source=str(mapped),
)["id"]
record = act("Officer Lee", "Start report", call=linked, title="Property log")["id"]
assert act("Officer Lee", "Start report", call=linked, title="Retry")["id"] == record
act("Officer Lee", "Submitted", report=record, version=1, body="Private serial.")
act("Sgt Ellis", "Approved", report=record, version=2, body="Reviewed")
release = act(
    "Clerk Vale",
    "Release",
    report=record,
    version=3,
    public_text="Keys recovered.",
    recipient="Public",
    photos=[str(photo)],
)
act("Officer Lee", "Supplement", report=record, version=3, body="Claimed.")
proof = act("Clerk Vale", "Read")
assert (
    proof["releases"][0]["revision"] == 3
    and proof["releases"][0]["public_text"] == "Keys recovered."
)
assert (
    proof["releasePhotos"][0]["photo"] == photo
    and proof["releasePhotos"][0]["release"] == release["id"]
)
print(
    "PASS Helpdesk incident origin, idempotent linked report, source photo attribution and release pinned across supplement."
)
with connection() as db:
    patrol = db.execute(
        "INSERT INTO webos_shifts.patrol_round VALUES(gen_random_uuid(),1) RETURNING patrol"
    ).fetchone()["patrol"]
    db.execute(
        "INSERT INTO enrolled_round VALUES (%s,'Guard Lane',%s,1)", (school, patrol)
    )
expect_denied(
    lambda: act("Guard Lane", "Import signed round", patrol=patrol, round_no=1)
)
with connection() as db:
    signed = db.execute(
        "INSERT INTO webos_shifts.patrol_observation(nonce,note,actor,observed_at,patrol,round_no) VALUES(gen_random_uuid(),'Bike rack empty','guard-subject',now(),%s,1) RETURNING nonce",
        (patrol,),
    ).fetchone()["nonce"]
for _ in range(2):
    act("Guard Lane", "Import signed round", patrol=patrol, round_no=1)
assert (
    len(
        [
            s
            for s in act("Desk A", "Read")["sources"]
            if s["observation"] == signed and s["author"] == "guard-subject"
        ]
    )
    == 1
)
expect_denied(
    lambda: operate(
        others["Guard Lane"],
        dict(action="Import signed round", patrol=patrol, round_no=1),
    )
)
print("PASS enrolled round admission, original author, retry, cross-exercise denial.")
