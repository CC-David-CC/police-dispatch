import hashlib
import secrets
from dispatch import field, require


def start(db, profile, name):
    exercise = db.execute(
        "INSERT INTO exercise(profile,name) VALUES (%s,%s) RETURNING id",
        (profile, name),
    ).fetchone()["id"]
    codes = {}
    for role, actor in [
        ("guard", "Guard Lane"),
        ("dispatcher", "Desk A"),
        ("dispatcher", "Desk B"),
        ("officer", "Officer Lee"),
        ("officer", "Officer Park"),
        ("supervisor", "Sgt Ellis"),
        ("clerk", "Clerk Vale"),
        ("instructor", "Instructor"),
    ]:
        code = secrets.token_urlsafe(32)
        db.execute(
            "INSERT INTO seat VALUES (%s,%s,%s,%s)",
            (exercise, actor, role, hashlib.sha256(code.encode()).hexdigest()),
        )
        codes[actor] = code
    prefix = "Campus" if profile == "Campus" else "Patrol"
    for number, officer in enumerate(("Officer Lee", "Officer Park", "Officer Lee"), 1):
        db.execute(
            "INSERT INTO unit VALUES (%s,%s,%s)",
            (exercise, f"{prefix} {number}", officer),
        )
    return exercise, codes


def training(db, seat, action, data):
    if action == "Start exercise":
        require(seat["role"] == "instructor", "Instructor seat required.")
        _, codes = start(db, field(data, "profile"), field(data, "name", 120))
        return {"codes": codes}
    require(seat["role"] == "guard", "Guard seat required.")
    if action == "Import signed round":
        row = db.execute(
            """
            SELECT o.nonce FROM enrolled_round r JOIN webos_shifts.patrol_observation o
              USING(patrol,round_no)
            WHERE r.exercise=%s AND r.actor=%s AND r.patrol=%s AND r.round_no=%s
        """,
            (seat["exercise"], seat["actor"], data.get("patrol"), data.get("round_no")),
        ).fetchone()
        require(row, "The assigned round needs a signed Shifts observation.")
        db.execute(
            """INSERT INTO source(exercise,observation) VALUES(%s,%s)
                   ON CONFLICT(exercise,observation) DO NOTHING""",
            (seat["exercise"], row["nonce"]),
        )
        return
    # This adapter is installed exclusively in the disposable source fixture.
    enabled = db.execute(
        "SELECT to_regprocedure('police_rehearsal.observe(text,text)') AS fn"
    ).fetchone()["fn"]
    require(enabled, "File this observation through the signed Shifts patrol service.")
    nonce = db.execute(
        "SELECT police_rehearsal.observe(%s,%s) AS nonce",
        (seat["actor"], field(data, "statement", 2000)),
    ).fetchone()["nonce"]
    db.execute(
        "INSERT INTO source(exercise,observation) VALUES (%s,%s)",
        (seat["exercise"], nonce),
    )
