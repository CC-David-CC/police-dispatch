"""Resolve every operational command against the signed WebOS account."""
import os
from uuid import UUID
from service import connection, state, command

DESKS = """
SELECT a.exercise,a.actor,s.role,e.name,e.profile,g.mode,
 EXISTS(SELECT 1 FROM duty_shift d WHERE (d.exercise,d.actor)=(a.exercise,a.actor)
        AND d.ended IS NULL) AS "onDuty"
FROM staff_account a JOIN seat s USING(exercise,actor)
JOIN exercise e ON e.id=a.exercise JOIN agency g ON g.exercise=a.exercise
WHERE a.subject=%s
"""


def operate_account(subject, operation, request):
    admin = subject in os.environ.get("POLICE_AGENCY_ADMINS", "").split() and bool(subject)
    training_admin = bool(subject) and subject in os.environ.get("POLICE_TRAINING_ADMINS", "").split()
    with connection() as db:
        if operation == "admin-status":
            return {"admin": admin or training_admin, "trainingOnly": training_admin and not admin,
                    "partnerDesks": bool((admin or training_admin) and db.execute(
                        "SELECT to_regclass('webos_legal.custody_issuer') IS NOT NULL AND "
                        "to_regclass('webos_fleet.custody_staff') IS NOT NULL AS installed").fetchone()["installed"]),
                    "custody": bool((admin or training_admin) and db.execute(
                        "SELECT to_regclass('custody.facility_staff') IS NOT NULL AS installed").fetchone()["installed"])}
        if operation in ("coverage-options","link-coverage"):
            if not (admin or training_admin):
                raise PermissionError("Agency administrator required.")
            from dispatch_coverage import configure
            return configure(db,subject,admin,operation,request)
        if operation == "provision":
            if not admin and not (training_admin and request.get("roster", {}).get("mode") == "training"):
                raise PermissionError("Agency administrator required.")
            from provision import provision
            roster = request["roster"]
            agency = provision(db, roster)
            if roster.get("registryGrants"):
                from vehicle_registry import provision_desks
                provision_desks(db, agency, roster["registryGrants"])
            if roster.get("facilityDesks"):
                from custody_management import configure
                configure(db,agency,roster["facilityDesks"])
            if roster.get("issuingDesks"):
                from webos_legal_backend.custody_orders import configure
                configure(db,agency,roster["issuingDesks"])
            if roster.get("transportDesks"):
                from webos_fleet_backend.person_transport import configure
                configure(db,agency,roster["transportDesks"])
            return {"exercise": agency}
        if operation == "desks":
            return {"desks": db.execute(DESKS + " ORDER BY e.name,a.actor", (subject,)).fetchall()}
        exercise = str(UUID(str(request.get("exercise"))))
        db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", (exercise,))
        seat = db.execute(DESKS + " AND a.exercise=%s", (subject, exercise)).fetchone()
        if seat is None:
            raise PermissionError("This account has no desk in the selected agency.")
        if operation == "start-shift":
            if not seat["onDuty"]:
                db.execute("INSERT INTO duty_shift(exercise,actor) VALUES (%s,%s)", (exercise,seat["actor"]))
            if seat["role"]=="dispatcher":
                from dispatch_coverage import offer_on_arrival
                offer_on_arrival(db,seat)
            return {"onDuty": True}
        if operation == "end-shift":
            if seat["role"]=="dispatcher" and seat["onDuty"]:
                from dispatch_coverage import offer_at_shift_end
                shift=db.execute("SELECT id,started FROM duty_shift WHERE exercise=%s AND actor=%s AND ended IS NULL",
                                 (exercise,seat["actor"])).fetchone()
                offer_at_shift_end(db,seat,shift)
            db.execute("UPDATE duty_shift SET ended=clock_timestamp() WHERE exercise=%s AND actor=%s AND ended IS NULL",
                       (exercise,seat["actor"]))
            return {"onDuty": False}
        if not seat["onDuty"]:
            raise PermissionError("Start your shift to open this desk.")
        data = request.get("command")
        if operation != "desk-command" or not isinstance(data, dict):
            raise ValueError("Unknown desk operation.")
        if data.get("action") == "Read":
            if seat["role"]=="dispatcher":
                from dispatch_coverage import offer_on_arrival
                offer_on_arrival(db,seat)
            return {**state(db, seat), "sharedDesk": False}
        if data.get("action") in ("Start exercise","File observation","Enter desk"):
            raise PermissionError("This action requires a legacy training seat.")
        return command(db, seat, data)
