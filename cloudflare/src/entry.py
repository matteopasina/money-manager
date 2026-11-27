"""Cloudflare Worker entry point. src/backend/ is a build copy of ../backend
(make worker-build); edit the real backend/, never the copy."""
from workers import asgi

from backend.cloudflare.worker import app, run_scheduled

_Http = asgi.entrypoint(app)


class Default(_Http):
    async def scheduled(self, controller, env, ctx):
        run_scheduled(env)
