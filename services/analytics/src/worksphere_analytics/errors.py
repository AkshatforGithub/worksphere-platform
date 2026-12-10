"""Errors in the same shape as the Express API: {"error": {"code", "message", "details"?, "requestId"}}."""

from __future__ import annotations

from typing import Any


class ServiceError(Exception):
    def __init__(
        self, status: int, code: str, message: str, *, details: Any = None, retry_after: int | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details
        self.retry_after = retry_after


def not_found(what: str) -> ServiceError:
    return ServiceError(404, "NOT_FOUND", f"{what} not found")


def forbidden(message: str = "You don't have permission to do that") -> ServiceError:
    return ServiceError(403, "FORBIDDEN", message)
