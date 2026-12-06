"""Run the normal WebOS staging server with signed training-desk admission."""

import json
import runpy
import sys
from pathlib import Path
from local_desks import desk_code
from webos_storage import FileGateway
import webos_storage
from aiohttp import web


class TrainingGateway(FileGateway):
    def _dispatch(self, principal, request):
        if request.get("resource") != "police-training":
            return super()._dispatch(principal, request)
        if principal.kind != "registered":
            raise web.HTTPForbidden(text="Sign in to open a training desk.")
        try:
            if request.get("operation") == "enter-desk":
                return {"code": desk_code(request.get("role"))}
            if request.get("operation") == "desk-command":
                from service import operate
                import psycopg

                data = request.get("command")
                token = request.get("seat")
                if (
                    not isinstance(data, dict)
                    or not isinstance(data.get("action"), str)
                    or not isinstance(token, str)
                    or len(token) > 128
                    or len(json.dumps(data)) > 32768
                ):
                    return {"error": "Invalid training desk request."}
                try:
                    return json.loads(json.dumps(operate(token, data), default=str))
                except (ValueError, KeyError, TypeError) as exc:
                    return {"error": str(exc)}
                except (psycopg.IntegrityError, psycopg.DataError):
                    return {
                        "error": "Conflicting assignment or invalid link. Refresh the board."
                    }
            raise web.HTTPBadRequest(text="Unknown training desk operation.")
        except PermissionError:
            raise web.HTTPForbidden(text="Training desk unavailable.") from None


if __name__ == "__main__":
    sys.path.append(str(Path(__file__).resolve().parents[1]))
    script = Path(sys.argv.pop(1)).resolve()
    sys.path.insert(0, str(script.parent))
    webos_storage.FileGateway = TrainingGateway
    runpy.run_path(str(script), run_name="__main__")
