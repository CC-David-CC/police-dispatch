"""Run the normal WebOS staging server with signed training-desk admission."""

import asyncio
import time
import json
import runpy
import sys
from pathlib import Path
from local_desks import desk_code
from webos_storage import FileGateway
import webos_storage
from aiohttp import web


class TrainingGateway(FileGateway):
    async def handle(self, request):
        if request.raw_path != "/gateway/public-safety-portal":
            return await super().handle(request)
        if request.method != "POST":
            raise web.HTTPMethodNotAllowed(request.method, ["POST"])
        if (request.headers.getall("Origin", []) != [self.gate.origin]
                or request.headers.getall("Host", []) != [self.host]):
            raise web.HTTPForbidden()
        if (request.content_type != "application/json" or request.headers.get("Content-Encoding")
                or not 0 < (request.content_length or 0) <= 3 * 1024 * 1024):
            raise web.HTTPBadRequest(text="Expected a bounded JSON request.")
        # A guest directory and receipt endpoint has its own anonymous request budget.
        minute = int(time.monotonic()) // 60
        if getattr(self, "guest_minute", None) != minute:
            self.guest_minute, self.guest_count = minute, 0
        self.guest_count += 1
        if self.guest_count > 240:
            raise web.HTTPTooManyRequests()
        from portal import portal
        from service import connection
        import psycopg
        try:
            async with asyncio.timeout(5):
                data = await request.json()
            if not isinstance(data, dict) or data.get("operation") not in (
                "destinations", "places", "submit", "receipt", "follow-up", "review"
            ):
                raise ValueError("Unsupported guest operation.")
            def execute():
                with connection() as db:
                    return portal(db, None, data["operation"], data)
            value = await asyncio.to_thread(execute)
            return self._response(json.loads(json.dumps(value, default=str)))
        except PermissionError:
            return self._response({"error": "Receipt unavailable."}, status=403)
        except (ValueError, KeyError, TypeError, psycopg.DataError):
            return self._response({"error": "Invalid portal request."}, status=400)
        except psycopg.IntegrityError:
            return self._response({"error": "Conflicting request."}, status=409)

    def _dispatch(self, principal, request):
        resource = request.get("resource")
        if resource in ("police-operations", "public-safety-portal", "vehicle-registry", "custody-management", "worldos-public-safety"):
            import psycopg
            try:
                if resource == "worldos-public-safety":
                    if principal.kind != "registered" or request.get("operation") != "overview":
                        raise PermissionError("Sign in to view incident work.")
                    from worldos_public_safety import overview
                    from service import connection
                    with connection() as db:
                        result = overview(db,principal.sub,request["agency"])
                elif resource == "custody-management":
                    if principal.kind != "registered":
                        raise PermissionError("Sign in to open Custody Management.")
                    from custody_management import operate
                    from service import connection
                    with connection() as db:
                        result = operate(db,principal.sub,request)
                elif resource == "vehicle-registry":
                    if principal.kind != "registered":
                        raise PermissionError("Sign in to open Vehicle Registry.")
                    from vehicle_registry import operate as registry_command
                    from service import connection
                    with connection() as db:
                        result = registry_command(db, principal.sub, request)
                elif resource == "police-operations":
                    if principal.kind != "registered":
                        raise PermissionError("Sign in with a rostered account.")
                    from operations import operate_account
                    result = operate_account(principal.sub, request.get("operation"), request)
                else:
                    attachment = request.get("attachment")
                    if isinstance(attachment, dict) and attachment.get("sourcePath"):
                        if principal.kind != "registered":
                            raise PermissionError("Sign in to attach a Files revision.")
                        snapshot = self.store.read(principal, attachment["sourcePath"], maximum_bytes=2*1024*1024)
                        if snapshot["sha256"] != attachment.get("sourceSha256") or snapshot["sha256"] != attachment.get("sha256"):
                            raise ValueError("The selected Files revision changed. Select it again.")
                    from portal import portal
                    from service import connection
                    with connection() as db:
                        result = portal(db, principal.sub if principal.kind == "registered" else None,
                                        request.get("operation"), request)
                return json.loads(json.dumps(result, default=str))
            except PermissionError as exc:
                raise web.HTTPForbidden(text=str(exc)) from None
            except (ValueError, KeyError, TypeError) as exc:
                return {"error": str(exc)}
            except (psycopg.IntegrityError, psycopg.DataError):
                return {"error": "Conflicting update or invalid reference. Refresh and try again."}
        if resource != "police-training":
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
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    script = Path(sys.argv.pop(1)).resolve()
    sys.path.insert(0, str(script.parent))
    webos_storage.FileGateway = TrainingGateway
    runpy.run_path(str(script), run_name="__main__")
