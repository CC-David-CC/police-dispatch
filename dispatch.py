"""Transactions run inside a server-selected exercise and seat."""


def field(data, key, limit=4000):
    value = data.get(key)
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
        raise ValueError(f"Enter a valid {key}.")
    return value.strip()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def dispatch(db, seat, action, data):
    ex, actor, role = seat["exercise"], seat["actor"], seat["role"]
    call = data.get("call")

    def event(kind, detail):
        return db.execute(
            "INSERT INTO event(exercise,call,actor,kind,detail) VALUES (%s,%s,%s,%s,%s) RETURNING id",
            (ex, call, actor, kind, detail),
        ).fetchone()["id"]

    if action == "Unit status":
        unit = field(data, "unit")
        row = db.execute(
            "SELECT a.state,u.officer FROM assignment a JOIN unit u USING(exercise) WHERE a.exercise=%s AND a.call=%s AND a.unit=%s AND u.name=a.unit",
            (ex, call, unit),
        ).fetchone()
        require(
            row
            and (
                role == "dispatcher" or (role == "officer" and row["officer"] == actor)
            ),
            "Choose an assigned unit.",
        )
        target = field(data, "state")
        require(
            target
            in {
                "Assigned": ["Acknowledged", "Cleared"],
                "Acknowledged": ["Arrived", "Cleared"],
                "Arrived": ["Cleared"],
            }.get(row["state"], []),
            "Invalid unit transition.",
        )
        db.execute(
            "UPDATE assignment SET state=%s WHERE exercise=%s AND call=%s AND unit=%s",
            (target, ex, call, unit),
        )
        event(target, unit)
        return
    require(role == "dispatcher", "Dispatcher seat required.")
    if action == "Open call":
        source = data.get("source") or None
        if source:
            old = db.execute(
                "SELECT id FROM call WHERE exercise=%s AND source=%s", (ex, source)
            ).fetchone()
            if old:
                return old
        call = db.execute(
            "INSERT INTO call(exercise,title,source) VALUES (%s,%s,%s) RETURNING id",
            (ex, field(data, "title", 120), source),
        ).fetchone()["id"]
        event("Location", field(data, "location", 200))
        return {"id": call}
    require(
        db.execute(
            "SELECT 1 FROM call WHERE exercise=%s AND id=%s", (ex, call)
        ).fetchone(),
        "Choose a call.",
    )
    require(
        not db.execute(
            "SELECT 1 FROM event WHERE exercise=%s AND call=%s AND kind='Closed'",
            (ex, call),
        ).fetchone(),
        "Call is closed.",
    )
    if action == "Caller statement":
        eid = event(action, field(data, "statement"))
        db.execute(
            "INSERT INTO caller VALUES (%s,%s,%s)",
            (ex, eid, field(data, "caller", 120)),
        )
    elif action in ("Location", "Handoff"):
        event(action, field(data, "detail"))
    elif action == "Assign":
        unit = field(data, "unit")
        db.execute(
            "INSERT INTO assignment VALUES (%s,%s,%s,'Assigned')", (ex, call, unit)
        )
        event("Assigned", unit)
    elif action == "Close":
        require(
            not db.execute(
                "SELECT 1 FROM assignment WHERE exercise=%s AND call=%s AND state<>'Cleared'",
                (ex, call),
            ).fetchone(),
            "Clear assigned units first.",
        )
        event("Closed", field(data, "disposition"))
    else:
        raise ValueError("Unknown dispatch operation.")
