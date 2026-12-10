"""
Service authentication. Only the Express API calls this service: for each
request it signs a short-lived HS256 token with a secret shared with this
service alone, naming the user it acts for, their role and organization.
The browser never holds such a token.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Literal

import jwt
from fastapi import Depends, Request

from .config import Settings
from .errors import ServiceError, forbidden

ISSUER = "worksphere-api"
AUDIENCE = "worksphere-analytics"
Role = Literal["org_owner", "project_manager", "member"]
ROLES: tuple[Role, ...] = ("org_owner", "project_manager", "member")


@dataclass(frozen=True, slots=True)
class Caller:
    user_id: str
    org_id: str
    role: Role

    @property
    def can_see_workload(self) -> bool:
        return self.role in ("org_owner", "project_manager")


def _unauthorized(message: str) -> ServiceError:
    return ServiceError(401, "UNAUTHENTICATED", message)


def verify_service_token(token: str, settings: Settings) -> Caller:
    try:
        claims = jwt.decode(
            token,
            settings.analytics_service_secret.get_secret_value(),
            algorithms=["HS256"],
            audience=AUDIENCE,
            issuer=ISSUER,
            options={"require": ["exp", "iat", "sub", "aud", "iss", "jti"]},
            leeway=5,
        )
    except jwt.ExpiredSignatureError:
        raise _unauthorized("Service token expired") from None
    except jwt.PyJWTError:
        raise _unauthorized("Invalid service token") from None
    if int(claims["exp"]) - int(claims["iat"]) > settings.service_token_max_age_seconds:
        raise _unauthorized("Service token lives too long")
    org_id, role = claims.get("orgId"), claims.get("role")
    if not isinstance(org_id, str) or not org_id or role not in ROLES:
        raise _unauthorized("Service token has no organization role")
    return Caller(user_id=str(claims["sub"]), org_id=org_id, role=role)


def current_caller(request: Request) -> Caller:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise _unauthorized("Missing service token")
    settings: Settings = request.app.state.settings
    return verify_service_token(token.strip(), settings)


def workload_viewer(caller: Annotated[Caller, Depends(current_caller)]) -> Caller:
    if not caller.can_see_workload:
        raise forbidden("Only owners and project managers can see workload across people")
    return caller


CallerDep = Annotated[Caller, Depends(current_caller)]
WorkloadCallerDep = Annotated[Caller, Depends(workload_viewer)]
