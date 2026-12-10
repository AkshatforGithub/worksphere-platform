"""Typed input documents and output chunks for the knowledge pipeline."""

from __future__ import annotations

from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

SourceType = Literal["project", "task", "comment"]
OrgRole = Literal["org_owner", "project_manager", "member"]
ALL_ROLES: tuple[OrgRole, ...] = ("org_owner", "project_manager", "member")
MAX_TEXT_CHARS = 100_000


class KnowledgeDoc(BaseModel):
    """One searchable source: a project brief, a task or a comment."""

    model_config = ConfigDict(frozen=True, extra="forbid", populate_by_name=True)

    org_id: str = Field(alias="orgId", min_length=1, max_length=64)
    project_id: str = Field(alias="projectId", min_length=1, max_length=64)
    source_type: SourceType = Field(alias="sourceType")
    source_id: str = Field(alias="sourceId", min_length=1, max_length=64)
    source_ref: str = Field(alias="sourceRef", min_length=1, max_length=32)
    text: str = Field(max_length=MAX_TEXT_CHARS)
    updated_at: AwareDatetime = Field(alias="updatedAt")
    allowed_roles: tuple[OrgRole, ...] = Field(default=ALL_ROLES, alias="allowedRoles", min_length=1)
    # A tombstone: the source was deleted and its chunks must go.
    deleted: bool = False

    @field_validator("allowed_roles")
    @classmethod
    def _sorted_unique(cls, v: tuple[OrgRole, ...]) -> tuple[OrgRole, ...]:
        # Same order the API stores, so content hashes match.
        return tuple(r for r in ALL_ROLES if r in v)

    @property
    def key(self) -> str:
        return f"{self.source_type}:{self.source_id}"


class Chunk(BaseModel):
    """One output row, shaped like the API's document_chunks table."""

    model_config = ConfigDict(frozen=True, populate_by_name=True, serialize_by_alias=True)

    id: str
    org_id: str = Field(alias="orgId")
    project_id: str = Field(alias="projectId")
    source_type: SourceType = Field(alias="sourceType")
    source_id: str = Field(alias="sourceId")
    source_ref: str = Field(alias="sourceRef")
    chunk_index: int = Field(alias="chunkIndex", ge=0)
    content: str
    content_hash: str = Field(alias="contentHash")
    embedding: list[float]
    embedding_model: str = Field(alias="embeddingModel")
    embedding_version: int = Field(alias="embeddingVersion")
    allowed_roles: tuple[OrgRole, ...] = Field(alias="allowedRoles")
