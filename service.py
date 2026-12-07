"""Loopback training gateway. Set POLICE_DSN and place police-records on PYTHONPATH."""

import hashlib
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import psycopg
from psycopg.rows import dict_row
from dispatch import dispatch
from records import records
from training import training
from rehearsal.local_desks import desk_code

REPORT_ACTIONS = {
    "Start report",
    "Draft",
    "Submitted",
    "Returned",
    "Approved",
    "Supplement",
    "Party",
    "Property",
    "Release",
}


def connection():
    return psycopg.connect(
        os.environ["POLICE_DSN"],
        row_factory=dict_row,
        options="-c search_path=police,pg_catalog",
    )


def state(db, seat):
    ex = seat["exercise"]
    result = {"actor": seat["actor"], "role": seat["role"]}

    def rows(query):
        return db.execute(query, (ex,)).fetchall()

    result["exercise"] = rows("SELECT name,profile FROM exercise WHERE id=%s")[0]
    for name, query in {
        "sources": "SELECT * FROM source_detail WHERE exercise=%s ORDER BY at",
        "calls": "SELECT * FROM call WHERE exercise=%s ORDER BY id",
        "units": "SELECT * FROM unit WHERE exercise=%s ORDER BY name",
        "assignments": "SELECT * FROM assignment WHERE exercise=%s ORDER BY call,unit",
        "timeline": "SELECT e.*,c.name AS caller FROM event e LEFT JOIN caller c ON (e.exercise,e.id)=(c.exercise,c.event) WHERE e.exercise=%s ORDER BY id",
    }.items():
        result[name] = rows(query)
    result["rounds"] = db.execute(
        "SELECT patrol,round_no FROM enrolled_round WHERE exercise=%s AND actor=%s ORDER BY patrol,round_no",
        (ex, seat["actor"]),
    ).fetchall()
    result["fixture"] = bool(
        db.execute(
            "SELECT to_regprocedure('police_rehearsal.observe(text,text)') AS fn"
        ).fetchone()["fn"]
    )
    if seat["role"] in ("officer", "supervisor", "clerk", "instructor"):
        for key, table, order in [
            ("reports", "report", "id"),
            ("versions", "revision", "report,number"),
            ("parties", "party", "name"),
            ("items", "property", "description"),
            ("releases", "release", "at"),
        ]:
            result[key] = rows(
                f"SELECT * FROM {table} WHERE exercise=%s ORDER BY {order}"
            )
        result["photos"] = rows(
            "SELECT report,id,filename,original FROM case_photo WHERE exercise=%s ORDER BY id"
        )
        result["releasePhotos"] = rows(
            "SELECT report,release,photo FROM release_photo WHERE exercise=%s ORDER BY report,release,photo"
        )
    else:
        result["reports"] = rows(
            "SELECT id,call FROM report WHERE exercise=%s AND call IS NOT NULL ORDER BY id"
        )
    if "mode" in seat:
        from dispatch import dispatch_state
        result.update(dispatch_state(db, seat))
        result["mode"] = seat["mode"]
        result["agency"] = str(ex)
        if seat["role"] == "officer":
            calls = {row["id"] for row in db.execute("""
                SELECT call AS id FROM assignment a JOIN unit u
                 ON (a.exercise,a.unit)=(u.exercise,u.name)
                 WHERE a.exercise=%s AND u.officer=%s
                UNION SELECT call FROM event WHERE exercise=%s AND actor=%s AND kind='Field initiated'
                """, (ex, seat["actor"], ex, seat["actor"]))}
            result["calls"] = [c for c in result["calls"] if c["id"] in calls]
            result["units"] = [u for u in result["units"] if u["officer"] == seat["actor"]]
            for key in ("assignments", "timeline"):
                result[key] = [row for row in result[key] if row["call"] in calls]
            sources = {c["source"] for c in result["calls"]}
            result["sources"] = [row for row in result["sources"] if row["id"] in sources]
    return result


def operate(token, data):
    with connection() as db:
        if data["action"] == "Read":
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        seat = db.execute(
            "SELECT exercise,actor,role FROM seat WHERE credential_hash=%s",
            (hashlib.sha256(token.encode()).hexdigest(),),
        ).fetchone()
        if not seat:
            raise PermissionError("Join with an assigned exercise code.")
        action = data["action"]
        if action in ("Read", "Enter desk"):
            shared = False
            if os.environ.get("POLICE_TRAINING_ROSTER"):
                allowed = db.execute(
                    "SELECT exercise FROM seat WHERE credential_hash=%s",
                    (hashlib.sha256(desk_code("dispatcher").encode()).hexdigest(),),
                ).fetchone()
                shared = bool(allowed and allowed["exercise"] == seat["exercise"])
            if action == "Enter desk":
                if not shared:
                    raise PermissionError("This exercise uses assigned roles.")
                return {"code": desk_code(data.get("role"))}
            return {**state(db, seat), "sharedDesk": shared}
        db.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s::text, 0))",
            (seat["exercise"],),
        )
        return command(db, seat, data)


def command(db, seat, data):
    action = data["action"]
    handler = records if action in REPORT_ACTIONS else dispatch
    if action in ("Start exercise", "File observation", "Import signed round"):
        handler = training
    return handler(db, seat, action, data) or {}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            if (
                self.path != "/api/police"
                or self.headers.get_content_type() != "application/json"
            ):
                raise ValueError("Invalid request.")
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 32768:
                raise ValueError("Invalid request size.")
            token = self.headers.get("Authorization", "")
            if not token.startswith("Bearer "):
                raise PermissionError("Exercise code required.")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict) or not isinstance(data.get("action"), str):
                raise ValueError("Invalid action.")
            result = operate(token[7:], data)
            status = 200
        except PermissionError as err:
            result, status = {"error": str(err)}, 403
        except (ValueError, KeyError, TypeError) as err:
            result, status = {"error": str(err)}, 400
        except (psycopg.IntegrityError, psycopg.DataError):
            result, status = (
                {
                    "error": "Conflicting assignment, invalid link, or duplicate entry. Refresh the board."
                },
                409,
            )
        payload = json.dumps(result, default=str).encode()
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    ThreadingHTTPServer(
        ("127.0.0.1", int(os.environ.get("POLICE_PORT", "18480"))), Handler
    ).serve_forever()
