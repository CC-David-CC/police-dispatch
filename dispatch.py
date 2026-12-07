"""Transactions run inside a server-selected exercise and seat."""

from uuid import UUID, uuid4

UNIT_TRANSITIONS = {
    "Assigned": ("Acknowledged", "Cleared"),
    "Acknowledged": ("Arrived", "Cleared"),
    "Arrived": ("Cleared",),
}



def field(data, key, limit=4000):
    value = data.get(key)
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
        raise ValueError(f"Enter a valid {key}.")
    return value.strip()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def dispatch_state(db, seat):
    """Return operations-only handover information, scoped to eligible desks."""
    if seat["role"] != "dispatcher":
        return {}
    ex = seat["exercise"]
    handovers = db.execute(
        """SELECT h.*, a.accepted_at,a.actor AS accepted_by,sr.version AS scheduled_version,
                  coalesce((SELECT jsonb_agg(jsonb_build_object(
                      'id',hc.call,'title',c.title,'location',hc.location,'units',
                      coalesce((SELECT jsonb_agg(jsonb_build_object('unit',hu.unit,'state',hu.state)
                                                 ORDER BY hu.unit)
                                FROM shift_handover_unit hu
                                WHERE (hu.exercise,hu.handover,hu.call)=(hc.exercise,hc.handover,hc.call)),
                               '[]'::jsonb)) ORDER BY hc.call)
                    FROM shift_handover_call hc JOIN call c ON (c.exercise,c.id)=(hc.exercise,hc.call)
                    WHERE (hc.exercise,hc.handover)=(h.exercise,h.id)),'[]'::jsonb) AS open_calls
           FROM shift_handover h LEFT JOIN shift_handover_ack a
             ON (a.exercise,a.handover)=(h.exercise,h.id)
           LEFT JOIN scheduled_relief sr ON (sr.exercise,sr.handover)=(h.exercise,h.id)
           WHERE h.exercise=%s ORDER BY h.id DESC LIMIT 50""",
        (ex,),
    ).fetchall()
    from dispatch_coverage import resolve_offer
    for offer in handovers:
        if offer["scheduled_version"] and not offer["accepted_at"]:
            offer["scheduled"] = resolve_offer(db,ex,offer["id"])
    targets = db.execute(
        "SELECT actor FROM seat WHERE exercise=%s AND role='dispatcher' AND actor<>%s ORDER BY actor",
        (ex, seat["actor"]),
    ).fetchall()
    intakes = db.execute(
        """WITH queue AS (
               SELECT exercise,id,call,display_label,submitted_at,title,location,statement,source,state
               FROM intake WHERE exercise=%s
               ORDER BY (state='received') DESC,submitted_at DESC,id LIMIT 100
           )
           SELECT i.id,i.call,i.display_label,i.submitted_at,i.title,i.location,i.statement,i.source,
                  i.state,r.reviewed_by,r.reviewed_at,r.resolution,
                  coalesce((SELECT jsonb_agg(f ORDER BY f.sent_at,f.id) FROM
                    (SELECT id,body,sent_at FROM portal.followup
                     WHERE (exercise,intake)=(i.exercise,i.id) ORDER BY sent_at DESC,id DESC LIMIT 10) f
                  ),'[]'::jsonb) AS followups,
                  coalesce((SELECT jsonb_agg(a ORDER BY a.uploaded_at,a.id) FROM
                    (SELECT id,filename,mime,encode(sha256,'hex') AS sha256,uploaded_at FROM portal.attachment
                     WHERE (exercise,intake)=(i.exercise,i.id) ORDER BY uploaded_at DESC,id DESC LIMIT 20) a
                  ),'[]'::jsonb) AS attachments
           FROM queue i LEFT JOIN intake_review r ON (r.exercise,r.intake)=(i.exercise,i.id)
           ORDER BY (i.state='received') DESC,i.submitted_at DESC,i.id""",
        (ex,),
    ).fetchall()
    ownership = db.execute("SELECT * FROM incident_responsibility WHERE exercise=%s ORDER BY id",(ex,)).fetchall()
    place_offers = db.execute("""SELECT o.id,o.label,o.latitude,o.longitude,o.revision FROM portal.place_offer o
        LEFT JOIN portal.place_decision d ON (d.exercise,d.offer)=(o.exercise,o.id)
        WHERE o.exercise=%s AND d.offer IS NULL ORDER BY o.offered_at""",(ex,)).fetchall()
    places = db.execute("SELECT * FROM portal.incident_place WHERE exercise=%s ORDER BY call,intake",(ex,)).fetchall()
    from dispatch_coverage import published
    schedule = published(db,ex) if db.execute("SELECT to_regprocedure('police.published_dispatch_duties(uuid,timestamptz)') AS fn").fetchone()["fn"] else []
    return {"placeOffers":place_offers,"places":places,"owners":ownership,"coverage":schedule,"handovers": handovers, "handoverRecipients": [row["actor"] for row in targets],
            "intakes": intakes}



def conflict(message, **details):
    return {"conflict": {"message": message, **details}}


def unit_status(db, seat, call, data, event):
    """Apply one legal unit transition or return a stable replay/conflict result."""
    ex, actor, role = seat["exercise"], seat["actor"], seat["role"]
    unit, target = field(data, "unit", 120), field(data, "state", 20)
    row = db.execute(
        """SELECT a.state,u.officer FROM assignment a
           JOIN unit u ON (u.exercise,u.name)=(a.exercise,a.unit)
           WHERE a.exercise=%s AND a.call=%s AND a.unit=%s""",
        (ex, call, unit),
    ).fetchone()
    require(row and (role == "dispatcher" or role == "officer" and row["officer"] == actor),
            "Choose an assigned unit.")
    request = data.get("mutation")
    mutation = UUID(request) if isinstance(request, str) else None
    expected = data.get("expectedState")
    if request is not None or expected is not None:
        require(mutation is not None and expected in UNIT_TRANSITIONS, "Invalid status update identity.")
        replay = db.execute(
            """SELECT call,unit,previous_state,target_state,event FROM unit_update_receipt
               WHERE exercise=%s AND actor=%s AND mutation=%s""",
            (ex, actor, mutation),
        ).fetchone()
        if replay:
            require((replay["call"], replay["unit"], replay["previous_state"], replay["target_state"])
                    == (call, unit, expected, target), "Status update identity was already used.")
            return {"event": str(replay["event"]), "replayed": True}
        if row["state"] != expected:
            return conflict(f"{unit} is now {row['state']}. Check the current assignment before sending.",
                            call=call, unit=unit, currentState=row["state"])
    require(target in UNIT_TRANSITIONS.get(row["state"], ()), "Invalid unit transition.")
    db.execute("UPDATE assignment SET state=%s WHERE exercise=%s AND call=%s AND unit=%s",
               (target, ex, call, unit))
    event_id = event(target, unit)
    if mutation:
        db.execute(
            """INSERT INTO unit_update_receipt
               (exercise,actor,mutation,call,unit,previous_state,target_state,event)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
            (ex, actor, mutation, call, unit, row["state"], target, event_id),
        )
    return {"event": str(event_id)}


def shift_handover(db, seat, action, data):
    """Capture open-call context or acknowledge the handover as its recipient."""
    ex, actor = seat["exercise"], seat["actor"]
    if action == "Send shift handover":
        recipient = field(data, "recipient", 120)
        require(recipient != actor and db.execute(
            "SELECT 1 FROM seat WHERE exercise=%s AND actor=%s AND role='dispatcher'",
            (ex, recipient),
        ).fetchone(), "Choose the receiving dispatcher.")
        handover = db.execute(
            """INSERT INTO shift_handover(exercise,from_actor,to_actor,note)
               VALUES (%s,%s,%s,%s) RETURNING id""",
            (ex, actor, recipient, field(data, "note")),
        ).fetchone()
        db.execute(
            """INSERT INTO shift_handover_call(exercise,handover,call,location)
               SELECT c.exercise,%s,c.id,
                      (SELECT e.detail FROM event e WHERE (e.exercise,e.call)=(c.exercise,c.id)
                       AND e.kind='Location' ORDER BY e.id DESC LIMIT 1)
               FROM call c JOIN incident_responsibility owner USING(exercise,id)
               WHERE c.exercise=%s AND (owner.actor IS NULL OR owner.actor=%s) AND NOT EXISTS
               (SELECT 1 FROM event e WHERE (e.exercise,e.call)=(c.exercise,c.id) AND e.kind='Closed')""",
            (handover["id"], ex, actor),
        )
        db.execute(
            """INSERT INTO shift_handover_unit(exercise,handover,call,unit,state)
               SELECT hc.exercise,hc.handover,hc.call,a.unit,a.state
               FROM shift_handover_call hc JOIN assignment a USING(exercise,call)
               WHERE (hc.exercise,hc.handover)=(%s,%s) AND a.state<>'Cleared'""",
            (ex, handover["id"]),
        )
        return {"id": str(handover["id"])}
    identifier = field(data, "handover", 20)
    require(identifier.isdecimal(), "Choose a handover.")
    row = db.execute(
        "SELECT id,to_actor FROM shift_handover WHERE exercise=%s AND id=%s",
        (ex, int(identifier)),
    ).fetchone()
    require(row, "Choose a handover addressed to this seat.")
    accepted=db.execute("SELECT actor FROM shift_handover_ack WHERE exercise=%s AND handover=%s",(ex,row["id"])).fetchone()
    if accepted:
        require(accepted["actor"]==actor,"This handover was accepted by another desk.")
        return {"id":str(row["id"])}
    from dispatch_coverage import resolve_offer
    current=resolve_offer(db,ex,row["id"])
    if current:
        require(current["actor"]==actor and current["due"] and current["status"]=="On duty",
                "The current roster and a checked-in dispatcher are required for scheduled relief.")
    else:
        require(row["to_actor"]==actor,"Choose a handover addressed to this seat.")
    require(not db.execute("""SELECT 1 FROM shift_handover h JOIN shift_handover_call hc
        ON (hc.exercise,hc.handover)=(h.exercise,h.id)
        JOIN event e ON (e.exercise,e.call)=(hc.exercise,hc.call)
        WHERE h.exercise=%s AND h.id=%s AND e.kind='Dispatch coverage accepted' AND e.at>=h.created_at""",
        (ex,row["id"])).fetchone(),"An incident has already been covered by another desk. Review the current board.")
    require(not db.execute("""SELECT 1 FROM shift_handover_call offered
        JOIN shift_handover_call newer USING(exercise,call)
        JOIN shift_handover_ack ack ON (ack.exercise,ack.handover)=(newer.exercise,newer.handover)
        WHERE offered.exercise=%s AND offered.handover=%s AND newer.handover>offered.handover""",(ex,row["id"])).fetchone(),
        "A later handover already transferred responsibility. Review the current board.")
    db.execute(
        "INSERT INTO shift_handover_ack VALUES (%s,%s,%s,clock_timestamp()) ON CONFLICT DO NOTHING",
        (ex, row["id"], actor),
    )
    return {"id": str(row["id"])}


def review_intake(db, seat, data):
    """Review exactly one received statement and link it to a call when appropriate."""
    ex, actor = seat["exercise"], seat["actor"]
    identifier = UUID(field(data, "intake", 36))
    outcome = field(data, "outcome", 20)
    require(outcome in ("accepted", "duplicate", "dismissed"), "Choose an intake disposition.")
    resolution = field(data, "resolution", 500)
    nonce = UUID(field(data, "mutation", 36)) if data.get("mutation") is not None else uuid4()
    row = db.execute(
        """SELECT i.*,r.reviewed_by,r.resolution
           FROM intake i LEFT JOIN intake_review r ON (r.exercise,r.intake)=(i.exercise,i.id)
           WHERE (i.exercise,i.id)=(%s,%s) FOR UPDATE OF i""",
        (ex, identifier),
    ).fetchone()
    require(row, "Choose a submission in this agency.")
    link = data.get("call") if outcome == "duplicate" else None
    if row["state"] != "received":
        if row["state"] == outcome and row["reviewed_by"] == actor and row["resolution"] == resolution and (
            outcome != "duplicate" or row["call"] == link
        ):
            return {"id": row["call"], "replayed": True}
        return conflict("This submission was already reviewed. See its recorded disposition.",
                        call=row["call"], currentState=row["state"])
    if outcome == "accepted":
        link = db.execute(
            "INSERT INTO call(exercise,title) VALUES (%s,%s) RETURNING id",
            (ex, row["title"]),
        ).fetchone()["id"]
        db.execute(
            """INSERT INTO event(exercise,call,actor,kind,detail) VALUES
               (%s,%s,%s,'Location',%s),(%s,%s,%s,'Intake statement',%s)""",
            (ex, link, actor, row["location"], ex, link, actor, row["statement"]),
        )
    if outcome == "duplicate":
        require(link and db.execute("SELECT 1 FROM call WHERE (exercise,id)=(%s,%s)", (ex, link)).fetchone(),
                "Choose a call in this agency to link the duplicate.")
    db.execute("UPDATE intake SET state=%s,call=%s WHERE (exercise,id)=(%s,%s)",
               (outcome, link, ex, identifier))
    db.execute(
        """INSERT INTO intake_review(exercise,intake,reviewed_by,resolution,disposition,call,mutation)
           VALUES (%s,%s,%s,%s,%s,%s,%s)""",
        (ex, identifier, actor, resolution, outcome, link, nonce),
    )
    return {"id": link}


def dispatch(db, seat, action, data):
    ex, actor, role = seat["exercise"], seat["actor"], seat["role"]
    call = data.get("call")

    def event(kind, detail):
        return db.execute(
            "INSERT INTO event(exercise,call,actor,kind,detail) VALUES (%s,%s,%s,%s,%s) RETURNING id",
            (ex, call, actor, kind, detail),
        ).fetchone()["id"]

    if action == "Unit status":
        return unit_status(db, seat, call, data, event)
    if action == "Open field incident":
        require(seat.get("mode") and role == "officer", "Officer desk required.")
        call = db.execute(
            "INSERT INTO call(exercise,title) VALUES (%s,%s) RETURNING id",
            (ex, field(data, "title", 120)),
        ).fetchone()["id"]
        event("Field initiated", field(data, "detail"))
        event("Location", field(data, "location", 200))
        return {"id": call}
    if action == "Field update":
        require(seat.get("mode") and role == "officer", "Officer desk required.")
        relevant = db.execute(
            """SELECT 1 FROM call c WHERE (c.exercise,c.id)=(%s,%s)
               AND (EXISTS(SELECT 1 FROM event e WHERE (e.exercise,e.call)=(c.exercise,c.id)
                           AND e.actor=%s AND e.kind='Field initiated')
                    OR EXISTS(SELECT 1 FROM assignment a
                              JOIN unit u ON (u.exercise,u.name)=(a.exercise,a.unit)
                              WHERE (a.exercise,a.call)=(c.exercise,c.id) AND u.officer=%s))
               AND NOT EXISTS(SELECT 1 FROM event e WHERE (e.exercise,e.call)=(c.exercise,c.id) AND e.kind='Closed')""",
            (ex, call, actor, actor),
        ).fetchone()
        require(relevant, "Choose one of your open calls.")
        event("Field update", field(data, "detail"))
        return {}
    require(role == "dispatcher", "Dispatcher seat required.")
    if action == "Review mapped place":
        require(seat.get("mode"),"Use a named dispatch desk.")
        offer,decision=UUID(field(data,"offer",36)),field(data,"decision",12)
        require(decision in ("Publish","Decline"),"Choose a location decision.")
        require(db.execute("SELECT 1 FROM portal.place_offer WHERE exercise=%s AND id=%s",(ex,offer)).fetchone(),
                "Choose a store offered to this agency.")
        db.execute("INSERT INTO portal.place_decision(exercise,offer,accepted,reviewer) VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                   (ex,offer,decision=="Publish",actor))
        require(db.execute("SELECT 1 FROM portal.place_decision WHERE (exercise,offer,accepted,reviewer)=(%s,%s,%s,%s)",
                           (ex,offer,decision=="Publish",actor)).fetchone(),"A dispatcher has already reviewed this location.")
        return {}
    if action == "Review intake":
        require(seat.get("mode"), "Named dispatcher desk required.")
        return review_intake(db, seat, data)
    if action in ("Send shift handover", "Accept shift handover"):
        require(seat.get("mode"), "Named dispatcher desk required.")
        return shift_handover(db, seat, action, data)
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
    if action == "Cover incident":
        require(seat.get("mode"),"Start a named dispatch shift.")
        owner = db.execute("SELECT actor,on_duty FROM incident_responsibility WHERE exercise=%s AND id=%s",(ex,call)).fetchone()
        require(owner and (owner["actor"] or "")==data.get("previousOwner") and not owner["on_duty"],
                "The coverage changed. Review the responsible desk.")
        event("Dispatch coverage accepted",field(data,"reason"))
    elif action == "Caller statement":
        eid = event(action, field(data, "statement"))
        db.execute(
            "INSERT INTO caller VALUES (%s,%s,%s)",
            (ex, eid, field(data, "caller", 120)),
        )
    elif action in ("Location", "Handoff"):
        event(action, field(data, "detail"))
    elif action == "Assign":
        unit = field(data, "unit")
        if seat.get("mode"):
            current = db.execute(
                "SELECT call,state FROM assignment WHERE exercise=%s AND unit=%s AND state<>'Cleared'",
                (ex, unit),
            ).fetchone()
            if current:
                return conflict(f"{unit} is already {current['state'].lower()} on call #{current['call']}.",
                                call=current["call"], unit=unit, currentState=current["state"])
            if db.execute("SELECT 1 FROM assignment WHERE exercise=%s AND call=%s AND unit=%s",
                          (ex, call, unit)).fetchone():
                return conflict(f"{unit} has already cleared this call.", call=call, unit=unit,
                                currentState="Cleared")
        db.execute("INSERT INTO assignment VALUES (%s,%s,%s,'Assigned')", (ex, call, unit))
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
