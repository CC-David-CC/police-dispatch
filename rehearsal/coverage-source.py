"""Exercise the published roster reader in a disposable copy of the police rehearsal DB.

Two fictional native Shifts editions and three named dispatch desks share one rolled-back transaction.
"""
import os
from datetime import datetime,timedelta,timezone
from secrets import token_urlsafe
from uuid import uuid4
from zoneinfo import ZoneInfo
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from dispatch import dispatch,shift_handover
from dispatch_coverage import next_duty,offer_at_shift_end,offer_on_arrival,resolve_offer

with psycopg.connect(os.environ["COVERAGE_TEST_DSN"],row_factory=dict_row,options="-c search_path=police,pg_catalog") as db:
    dbname=db.execute("SELECT current_database() AS name").fetchone()["name"]
    assert dbname=="worldos_qualification" or dbname.startswith("webos_qa_"), "Disposable qualification database required"
    owner="user:"+str(uuid4())
    db.execute("INSERT INTO webos_identity.account(subject,username,password_hash,created) VALUES (%s,%s,'unusable',1)",
               (owner,"fixture"+uuid4().hex[:12]))
    sid,x,y=str(uuid4()),token_urlsafe(32),token_urlsafe(32)
    db.execute("INSERT INTO webos_identity.registered_session VALUES(%s,%s,%s,0,extract(epoch from now())::bigint+600,%s,%s)",
               (token_urlsafe(32),sid,owner,x,y))
    for key,value in dict(subject=owner,session=sid,key_x=x,key_y=y).items():
        db.execute("SELECT set_config(%s,%s,true)",("webos_files."+key,value))
    db.execute("INSERT INTO webos_files.app_preview VALUES('shifts',%s)",(owner,))
    db.execute("INSERT INTO webos_files.volume(instance_id,maximum_homes) VALUES (%s,1000) ON CONFLICT DO NOTHING",(uuid4(),))
    db.execute("SELECT webos_files.open_home()")
    business,item,board_id=uuid4(),uuid4(),uuid4()
    db.execute("SELECT webos_business.provision(%s,'Duty qualification',%s,%s)",(business,owner,owner))
    db.execute("INSERT INTO webos_files.item(subject,id,directory) VALUES(%s,%s,false)",(owner,item))
    board=dict(id=board_id,site="dispatch",site_name="Dispatch desk",owner_subject=owner,business=business,item=item,ordinal=1)
    now=datetime.now(timezone.utc)
    zone=next(z for z in ("UTC","America/Los_Angeles","Asia/Tokyo") if 6<=now.astimezone(ZoneInfo(z)).hour<=21)
    local=now.astimezone(ZoneInfo(zone)).replace(minute=0,second=0,microsecond=0)
    at=local-timedelta(hours=2)
    day=local.date()
    monday=day-timedelta(days=day.weekday())
    db.execute("INSERT INTO webos_shifts.staffing_board VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s)",
               (board_id,owner,item,business,business,board["site"],board["site_name"],zone,monday))
    db.execute("""INSERT INTO webos_files.project_codec(codec,app,function_schema,writer,reader)
               VALUES('shifts/1-json-1','shifts','webos_shifts','write_edition','read_edition') ON CONFLICT DO NOTHING""")
    def edition(number,document):
        db.execute("SELECT webos_shifts.write_edition(%s,%s,%s,%s)",(owner,item,number,Jsonb(document)))
        db.execute("""WITH edition AS (SELECT convert_to(webos_shifts.read_edition(%s,%s,%s)::text,'UTF8') bytes)
            INSERT INTO webos_files.revision(subject,id,ordinal,digest,actor,accepted_at,codec,export_size)
            SELECT %s,%s,%s,encode(sha256(bytes),'hex'),%s,now(),'shifts/1-json-1',octet_length(bytes) FROM edition""",
            (owner,item,number,owner,item,number,owner))
        ref=db.execute("INSERT INTO webos_exchange.file_revision(owner_subject,item,ordinal) VALUES(%s,%s,%s) RETURNING revision",
                       (owner,item,number)).fetchone()
        db.execute("INSERT INTO webos_shifts.staffing_publication VALUES(%s,%s,%s,%s)",(board_id,number,ref["revision"],owner))
    agency=db.execute("INSERT INTO exercise(name,profile) VALUES('Duty verification','Test') RETURNING id").fetchone()["id"]
    db.execute("INSERT INTO agency VALUES (%s,'training')",(agency,))
    for actor in ['First','Relief','Alternate']:
        subject='user:'+str(uuid4())
        db.execute("INSERT INTO webos_identity.subject(subject) VALUES(%s)",(subject,))
        db.execute("INSERT INTO webos_teams.member VALUES (%s,%s,'worker')",(board["business"],subject))
        db.execute("INSERT INTO webos_shifts.staffing_person VALUES (%s,%s,%s)",(board["id"],actor,subject))
        db.execute("INSERT INTO seat VALUES(%s,%s,'dispatcher',%s)",(agency,actor,str(uuid4())))
        db.execute("INSERT INTO staff_account VALUES(%s,%s,%s)",(agency,subject,actor))
    db.execute("INSERT INTO coverage_board(board,exercise,duty,linked_by) VALUES(%s,%s,'Dispatcher',%s)",(board["id"],agency,board["owner_subject"]))
    date=day.isoformat()
    def read():
        return db.execute("SELECT * FROM published_dispatch_duties(%s,%s) ORDER BY starts",(agency,at)).fetchall()
    assert read()[0]["status"]=="Roster unavailable"
    def row(slot,person,start,end):
        return dict(id=slot,assigneeId=person,employee=person,date=date,start=start,end=end,role='Dispatcher',note='',breakMinutes=0)
    boundary=(local-timedelta(hours=1)).strftime('%H:%M')
    shifts=[row('morning','First',at.strftime('%H:%M'),boundary),row('afternoon','Relief',boundary,(local+timedelta(hours=1)).strftime('%H:%M'))]
    issue=dict(week=monday.isoformat(),revision=1,publishedAt=at.isoformat(),reason="Opening publication",rows=shifts)
    doc=dict(version=1,app="shifts",schemaVersion=1,location=dict(id=board["site"],name=board["site_name"],zone=zone),
             employees=[],shifts=[],swaps=[],availability={},attendance={},settings=dict(publications=[issue]))
    edition(1,doc)
    shift=db.execute("INSERT INTO duty_shift(exercise,actor,started) VALUES(%s,'First',%s) RETURNING id,started",(agency,at)).fetchone()
    duties=read()
    assert [r["status"] for r in duties]==["On duty","Scheduled"],duties
    assert next_duty(duties,"First",at)["actor"]=="Relief"
    seat=dict(exercise=agency,actor="First",role="dispatcher",mode="training")
    dispatch(db,seat,"Open call",{"title":"Store delivery","location":"Reception"})
    # Starting the due relief desk must work even when the outgoing dispatcher forgot to sign off.
    db.execute("SAVEPOINT arrival")
    db.execute("INSERT INTO duty_shift(exercise,actor) VALUES(%s,'Relief')",(agency,))
    offer_on_arrival(db,dict(seat,actor="Alternate"))
    assert not db.execute("SELECT FROM scheduled_relief WHERE shift=%s",(shift["id"],)).fetchone()
    offer_on_arrival(db,dict(seat,actor="Relief"))
    offer_on_arrival(db,dict(seat,actor="Relief"))
    arrival=db.execute("SELECT handover FROM scheduled_relief WHERE shift=%s",(shift["id"],)).fetchall()
    assert len(arrival)==1
    assert db.execute("SELECT actor FROM incident_responsibility WHERE exercise=%s",(agency,)).fetchone()["actor"]=="First"
    shift_handover(db,dict(seat,actor="Relief"),"Accept shift handover",dict(handover=str(arrival[0]["handover"])))
    assert db.execute("SELECT actor FROM incident_responsibility WHERE exercise=%s",(agency,)).fetchone()["actor"]=="Relief"
    db.execute("ROLLBACK TO SAVEPOINT arrival")
    offer_at_shift_end(db,seat,shift)
    offer=db.execute("SELECT handover FROM scheduled_relief WHERE shift=%s",(shift["id"],)).fetchone()["handover"]
    assert resolve_offer(db,agency,offer)["actor"]=="Relief"
    assert resolve_offer(db,agency,offer)["due"]
    try: shift_handover(db,dict(seat,actor="Relief"),"Accept shift handover",dict(handover=str(offer)))
    except ValueError as exc: assert "checked-in dispatcher" in str(exc)
    else: raise AssertionError("A no-show must leave the handover outstanding")
    assert not db.execute("SELECT FROM shift_handover_ack WHERE exercise=%s AND handover=%s",(agency,offer)).fetchone()
    assert db.execute("SELECT actor FROM incident_responsibility WHERE exercise=%s",(agency,)).fetchone()["actor"]=="First"
    assert next_duty([*duties,duties[-1]],"First",at) is None
    # A later Shifts publication names a different worker for the same slot.
    swapped={**shifts[1],"assigneeId":"Alternate","employee":"Alternate"}
    doc["settings"]["publications"].append({**issue,"revision":2,"reason":"Approved replacement","rows":[shifts[0],swapped]})
    edition(2,doc)
    current=resolve_offer(db,agency,offer)
    assert (current["actor"],current["version"],current["status"])==("Alternate",2,"Scheduled")
    db.execute("INSERT INTO duty_shift(exercise,actor) VALUES(%s,'Relief'),(%s,'Alternate')",(agency,agency))
    try: shift_handover(db,dict(seat,actor="Relief"),"Accept shift handover",dict(handover=str(offer)))
    except ValueError as exc: assert "current roster" in str(exc)
    else: raise AssertionError("A replaced dispatcher should not receive the incidents")
    accepted=shift_handover(db,dict(seat,actor="Alternate"),"Accept shift handover",dict(handover=str(offer)))
    assert accepted==shift_handover(db,dict(seat,actor="Alternate"),"Accept shift handover",dict(handover=str(offer)))
    assert db.execute("SELECT actor FROM incident_responsibility WHERE exercise=%s",(agency,)).fetchone()["actor"]=="Alternate"
    db.rollback()
print("PASS native Shifts edition, published coverage, automatic relief on departure or arrival without sign-off, ambiguous-slot fallback no-show retaining responsibility, revised slot, denied former recipient and checked-in relief accepting once.")
