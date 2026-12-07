"""Link an agency desk to an authorized Shifts publication."""
from uuid import UUID
from dispatch import field, require


def configure(db, subject, full_admin, operation, data):
    if operation == "coverage-options":
        agencies = db.execute("""
            SELECT e.id,e.name,g.mode FROM agency g JOIN exercise e ON e.id=g.exercise
            WHERE %s OR mode='training' ORDER BY e.name,e.id""",(full_admin,)).fetchall()
        boards = db.execute("SELECT * FROM managed_coverage(%s)",(subject,)).fetchall()
        return {"agencies":agencies,"boards":boards}
    agency,board = UUID(data["exercise"]),UUID(data["board"])
    duty = field(data,"duty",120)
    require(db.execute("SELECT 1 FROM agency WHERE exercise=%s AND (%s OR mode='training')",
                       (agency,full_admin)).fetchone(),"Choose an authorized agency.")
    require(db.execute("SELECT 1 FROM managed_coverage(%s) WHERE id=%s",(subject,board)).fetchone(),
            "Choose a published Shifts board you manage.")
    db.execute("INSERT INTO coverage_board(board,exercise,duty,linked_by) VALUES(%s,%s,%s,%s) ON CONFLICT DO NOTHING",
               (board,agency,duty,subject))
    require(db.execute("SELECT 1 FROM coverage_board WHERE (board,exercise,duty)=(%s,%s,%s)",(board,agency,duty)).fetchone(),
            "This roster already covers a different jurisdiction or duty.")
    return {"linked":True}


def published(db,agency):
    return db.execute("""SELECT * FROM published_dispatch_duties(%s,clock_timestamp())
        ORDER BY starts NULLS FIRST,site,slot""",(agency,)).fetchall()


def next_duty(rows, actor, at):
    """Resolve one published dispatcher slot at the outgoing shift boundary."""
    if any(row["status"]=="Roster unavailable" for row in rows):
        return None
    outgoing = [row for row in rows if row["actor"]==actor and row["starts"]<=at<row["ends"]]
    if len(outgoing)!=1:
        return None
    boundary = outgoing[0]["ends"]
    following = [row for row in rows if row["starts"]==boundary and row["site_key"]==outgoing[0]["site_key"]]
    if len(following)!=1 or following[0]["actor"] in (None,actor):
        return None
    return following[0]


def offer_at_shift_end(db,seat,shift,*,incoming=None,at=None):
    from dispatch import shift_handover
    agency, actor = seat["exercise"],seat["actor"]
    if not db.execute("SELECT 1 FROM coverage_board WHERE exercise=%s",(agency,)).fetchone():
        return
    # A dispatcher who has already sent a handover for this shift can end it normally.
    if db.execute("SELECT 1 FROM shift_handover WHERE exercise=%s AND from_actor=%s AND created_at>=%s",
                  (agency,actor,shift["started"])).fetchone(): return
    if not db.execute("""SELECT 1 FROM incident_responsibility r WHERE exercise=%s
            AND (actor=%s OR actor IS NULL) AND NOT EXISTS(SELECT FROM event e
            WHERE (e.exercise,e.call)=(r.exercise,r.id) AND kind='Closed')""",(agency,actor)).fetchone(): return
    # The actual start of the logged-in shift identifies its roster edition across midnight.
    rows=db.execute("SELECT * FROM published_dispatch_duties(%s,%s)",(agency,shift["started"])).fetchall()
    successor=next_duty(rows,actor,shift["started"])
    if not successor: return
    if incoming is not None and (successor["actor"]!=incoming or not successor["starts"]<=at<successor["ends"]):
        return
    offer=shift_handover(db,seat,"Send shift handover",dict(recipient=successor["actor"],note="Review open incidents from the outgoing shift."))
    db.execute("""INSERT INTO scheduled_relief(exercise,handover,shift,board,slot,expected_start,version)
        VALUES (%s,%s,%s,%s,%s,%s,%s)""",(agency,int(offer["id"]),shift["id"],successor["board"],
              successor["slot"],successor["starts"],successor["version"]))


def offer_on_arrival(db,seat):
    """Offer incidents to the scheduled relief even if the previous desk is still signed in."""
    agency = seat["exercise"]
    if not db.execute("SELECT 1 FROM coverage_board WHERE exercise=%s",(agency,)).fetchone():
        return
    now = db.execute("SELECT clock_timestamp() AS instant").fetchone()["instant"]
    shifts = db.execute("""SELECT DISTINCT d.id,d.actor,d.started FROM duty_shift d
        JOIN incident_responsibility r ON (r.exercise,r.actor)=(d.exercise,d.actor)
        WHERE d.exercise=%s AND d.ended IS NULL AND d.actor<>%s AND NOT EXISTS
        (SELECT FROM event e WHERE (e.exercise,e.call)=(r.exercise,r.id) AND e.kind='Closed')""",
        (agency,seat["actor"])).fetchall()
    for shift in shifts:
        offer_at_shift_end(db,dict(seat,actor=shift["actor"]),shift,incoming=seat["actor"],at=now)


def resolve_offer(db, agency, handover):
    """Preserve the original offer while checking the current publication for a swap."""
    scheduled=db.execute("SELECT * FROM scheduled_relief WHERE exercise=%s AND handover=%s",
                         (agency,handover)).fetchone()
    if not scheduled:
        return None
    return db.execute("""SELECT actor,status,version,starts,ends, clock_timestamp() <@ tstzrange(starts,ends,'[)') AS due
        FROM published_dispatch_duties(%s,%s) WHERE board=%s AND slot=%s""",
        (agency,scheduled["expected_start"],scheduled["board"],scheduled["slot"])).fetchone() or {
            "actor":None,"status":"Coverage gap","version":None,"due":False}
