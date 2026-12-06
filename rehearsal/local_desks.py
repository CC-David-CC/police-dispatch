"""Grant the two operator-selected desks for the shared local training exercise."""

import json
import os
from pathlib import Path

ACTORS = {"dispatcher": "Desk A", "officer": "Officer Lee"}


def desk_code(role):
    path = os.environ.get("POLICE_TRAINING_ROSTER")
    if not path or role not in ACTORS:
        raise PermissionError("This training desk is unavailable.")
    return json.loads(Path(path).read_text())[ACTORS[role]]
