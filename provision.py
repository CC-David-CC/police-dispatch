"""Provision a named agency from a roster. Input subjects are WebOS account IDs."""
import argparse
import json
from uuid import UUID

from service import connection
from dispatch import field


def provision(db, roster):
    agency = str(UUID(roster["exercise"]))
    mode = roster["mode"]
    if mode not in ("training", "operational"):
        raise ValueError("Unknown agency mode.")
    name, profile = (field(roster, key, 120) for key in ("name", "profile"))
    public_intake = roster.get("publicIntake", False)
    if not isinstance(public_intake, bool):
        raise ValueError("Public intake must be explicitly enabled or disabled.")
    intake_label = field(roster, "intakeLabel", 120) if public_intake else None
    if not isinstance(roster.get("staff"), list) or not roster["staff"] or not isinstance(roster.get("units"), list):
        raise ValueError("Supply a staff roster and a unit list.")
    db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,0))", (agency,))
    existing = db.execute("""SELECT e.name,e.profile,a.mode FROM exercise e JOIN agency a ON a.exercise=e.id
                             WHERE e.id=%s""",(agency,)).fetchone()
    if existing:
        members = db.execute("""SELECT s.subject,s.actor,t.role FROM staff_account s JOIN seat t USING(exercise,actor)
                                WHERE s.exercise=%s ORDER BY subject""",(agency,)).fetchall()
        units = db.execute("SELECT name,officer FROM unit WHERE exercise=%s ORDER BY name",(agency,)).fetchall()
        def same_rows(fields, submitted, saved):
            return sorted(tuple(field(row, k, 200) for k in fields) for row in submitted) == sorted(
                tuple(row[k] for k in fields) for row in saved)
        public_row = db.execute("SELECT label,enabled FROM portal.destination WHERE exercise=%s AND slug='resident'", (agency,)).fetchone()
        intake_matches = ((public_row == {"label": intake_label, "enabled": True}) if public_intake
                          else (public_row is None or not public_row["enabled"]))
        if (existing == {"name":name, "profile":profile, "mode":mode}
                and same_rows(("subject","actor","role"), roster["staff"], members)
                and same_rows(("name","officer"), roster["units"], units)
                and intake_matches):
            return agency
        raise ValueError("This agency ID already has a different roster.")
    db.execute("INSERT INTO exercise(id,profile,name) VALUES (%s,%s,%s)", (agency, profile, name))
    db.execute("INSERT INTO agency VALUES (%s,%s)", (agency, mode))
    if public_intake:
        db.execute("INSERT INTO portal.destination(exercise,slug,label,enabled) VALUES (%s,'resident',%s,true)",
                   (agency, intake_label))
    for member in roster["staff"]:
        subject, actor, role = (field(member, key, 200) for key in ("subject", "actor", "role"))
        if role not in ("officer","dispatcher","clerk","supervisor","guard"):
            raise ValueError("Unknown staff role.")
        # This marker cannot equal a SHA-256 bearer digest.
        db.execute("INSERT INTO seat VALUES (%s,%s,%s,%s)",
                   (agency, actor, role, f"account:{agency}:{subject}"))
        db.execute("INSERT INTO staff_account VALUES (%s,%s,%s)", (agency, subject, actor))
    for unit in roster["units"]:
        officer = field(unit, "officer", 200)
        result = db.execute("""INSERT INTO unit SELECT exercise,%s,actor FROM seat
                    WHERE exercise=%s AND actor=%s AND role='officer'""",
                            (field(unit, "name", 120), agency, officer))
        if not result.rowcount:
            raise ValueError("Unit must reference a rostered officer.")
    return agency


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roster", type=argparse.FileType("r"))
    args = parser.parse_args()
    with connection() as db:
        agency = provision(db, json.load(args.roster))
    print(agency)
