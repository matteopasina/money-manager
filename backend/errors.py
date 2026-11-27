"""Domain errors. Services raise these; main.py maps them to HTTP at the edge
({"detail": message} with the class's status code)."""


class DomainError(Exception):
    """Base class; the message is safe to show to the user."""
    status_code = 400


class InvalidInput(DomainError, ValueError):
    """400: the request asks for something impossible (bad dates, coordinates…)."""


class NotFound(DomainError):
    status_code = 404


class Conflict(DomainError):
    """409: a uniqueness rule would be broken (duplicate name, second budget...)."""
    status_code = 409


class NotEnoughData(DomainError):
    """422: the calculation needs more history."""
    status_code = 422


class IntegrationError(DomainError):
    """A bank/broker integration failed; `status_code` is the HTTP status the
    API answers with (400 setup problem, 502/503/504 upstream trouble)."""

    def __init__(self, status_code: int, message: str, *, code: str | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code   # upstream error code, e.g. Enable Banking's EXPIRED_SESSION
