"""Cloudflare Worker entry point. src/backend/ is a build copy of ../backend
(make worker-build); edit the real backend/, never the copy."""
from workers import asgi

from backend.cloudflare.worker import app, run_scheduled

_Http = asgi.entrypoint(app)


class Default(_Http):
    async def scheduled(self, controller, env, ctx):
        # The bindings and secrets are on self.env; the `env` argument did not
        # carry the secrets in production (FERNET_KEY missing, 2026-11-29).
        run_scheduled(self.env)
