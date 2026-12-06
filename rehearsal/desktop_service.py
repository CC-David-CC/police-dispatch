"""Run the normal WebOS staging server with signed training-desk admission."""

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
        if principal.kind != "registered" or request.get("operation") != "enter-desk":
            raise web.HTTPForbidden(text="Sign in to open a training desk.")
        try:
            return {"code": desk_code(request.get("role"))}
        except PermissionError:
            raise web.HTTPForbidden(text="Training desk unavailable.") from None


if __name__ == "__main__":
    script = Path(sys.argv.pop(1)).resolve()
    sys.path.insert(0, str(script.parent))
    webos_storage.FileGateway = TrainingGateway
    runpy.run_path(str(script), run_name="__main__")
