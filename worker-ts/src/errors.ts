/** DomainError subclasses, mapped to HTTP by one handler (port of backend/errors.py). */
export class DomainError extends Error {
  status = 400;
}
export class InvalidInput extends DomainError {
  status = 400;
}
export class NotFound extends DomainError {
  status = 404;
}
export class Conflict extends DomainError {
  status = 409;
}
export class NotEnoughData extends DomainError {
  status = 422;
}
/** A bank/broker integration failed; `status` is what the API answers with
 * (400 setup problem, 502/503/504 upstream trouble). */
export class IntegrationError extends DomainError {
  constructor(status: number, message: string, readonly code?: string) {
    super(message);
    this.status = status;
  }
}

/** FastAPI's HTTPException: a status with {"detail": message}. */
export class HttpError extends Error {
  constructor(readonly status: number, readonly detail: unknown) {
    super(typeof detail === "string" ? detail : "HTTP error");
  }
}
