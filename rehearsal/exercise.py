"""Issue training seats. An operator can admit one authorized fictional source."""

import argparse, json
from service import connection
from training import start

p = argparse.ArgumentParser()
p.add_argument("profile", choices=["Campus", "Municipal"])
p.add_argument("name")
group = p.add_mutually_exclusive_group()
group.add_argument("--observation")
group.add_argument("--incident")
group.add_argument("--round", nargs=2, metavar=("PATROL_UUID", "ORDINAL"))
args = p.parse_args()
with connection() as db:
    ex, codes = start(db, args.profile, args.name)
    if args.round:
        db.execute(
            "INSERT INTO enrolled_round VALUES (%s,'Guard Lane',%s,%s)",
            (ex, args.round[0], int(args.round[1])),
        )
    if args.observation or args.incident:
        db.execute(
            "INSERT INTO source(exercise,observation,incident) VALUES (%s,%s,%s)",
            (ex, args.observation, args.incident),
        )
print(json.dumps(codes, indent=2))
