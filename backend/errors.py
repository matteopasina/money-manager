"""Domain errors. Services raise these; routers map them to HTTP at the edge."""


class DomainError(Exception):
    """Base class; the message is safe to show to the user."""


class NotFound(DomainError):
    pass


class Conflict(DomainError):
    """A uniqueness rule would be broken (duplicate name, second budget...)."""
