"""Same-origin loopback rehearsal proxy for the two loopback services."""

from aiohttp import ClientSession, web


async def proxy(req):
    port = 18480 if req.path == "/api/police" else 18483
    headers = {
        k: v
        for k, v in req.headers.items()
        if k.lower() not in ("connection", "transfer-encoding")
    }
    async with ClientSession(auto_decompress=False) as client:
        async with client.request(
            req.method,
            f"http://127.0.0.1:{port}" + req.raw_path,
            headers=headers,
            data=await req.read(),
            allow_redirects=False,
        ) as result:
            response = web.StreamResponse(status=result.status, headers=result.headers)
            await response.prepare(req)
            async for chunk in result.content.iter_chunked(65536):
                await response.write(chunk)
            return response


app = web.Application(client_max_size=64 * 1024 * 1024)
app.router.add_route("*", "/{path:.*}", proxy)
web.run_app(app, host="127.0.0.1", port=18481)
