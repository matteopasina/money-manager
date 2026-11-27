"""Domain errors. Services raise these; routers map them to HTTP at the edge."""


class DomainError(Exception):
    """Base class; the message is safe to show to the user."""


class NotFound(DomainError):
    pass


class Conflict(DomainError):
    """A uniqueness rule would be broken (duplicate name, second budget...)."""


class IntegrationError(DomainError):
    """A bank/broker integration failed; `status_code` is the HTTP status the
    API answers with (400 setup problem, 502/503/504 upstream trouble)."""

    def __init__(self, status_code: int, message: str, *, code: str | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code   # upstream error code, e.g. Enable Banking's EXPIRED_SESSION
