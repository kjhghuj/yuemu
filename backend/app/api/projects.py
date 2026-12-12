import json
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field, JsonValue, StringConstraints, field_validator
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import DataError

from app.api.errors import ApiError, ErrorResponse
from app.auth.session import CurrentUser
from app.database.models import Project, ProjectVersion
from app.database.session import DatabaseSession

router = APIRouter(prefix="/projects", tags=["云端画布"], responses={401: {"model": ErrorResponse}})
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, pattern=r"^[^\x00]+$")]
Version = Annotated[int, Field(strict=True, ge=1)]
Document = dict[str, JsonValue]
NOT_FOUND = {404: {"model": ErrorResponse}}


class ProjectResponse(BaseModel):
    id: UUID
    title: str
    document: Document | None = None
    version: int
    created_at: datetime
    updated_at: datetime


class DocumentInput(BaseModel):
    document: Document | None

    @field_validator("document")
    @classmethod
    def validate_json_document(cls, document: Document | None) -> Document | None:
        if document is None:
            return None
        if (
            type(document.get("schemaVersion")) is not int or document["schemaVersion"] != 1
            or any(not isinstance(document.get(key), str) for key in ("id", "title", "createdAt", "updatedAt"))
            or any(
                not isinstance(document.get(key), list) or any(not isinstance(row, dict) for row in document[key])
                for key in ("nodes", "connections")
            )
        ):
            raise ValueError("画布文档结构无效。")
        json.dumps(document, allow_nan=False)
        return document


class CreateProjectInput(DocumentInput):
    title: Title
    document: Document | None = None


class UpdateProjectInput(DocumentInput):
    title: Title | None = None
    version: Version


class DuplicateProjectInput(BaseModel):
    title: Title | None = None


@router.get("", operation_id="listProjects")
def list_projects(database: DatabaseSession, user: CurrentUser) -> list[ProjectResponse]:
    rows = database.execute(
        _project_snapshots(user.id).order_by(Project.updated_at.desc(), Project.id.desc())
    )
    return [_response(project, document) for project, document in rows]


@router.post("", operation_id="createProject", status_code=201)
def create_project(body: CreateProjectInput, database: DatabaseSession, user: CurrentUser) -> ProjectResponse:
    return _create_project(database, user.id, body.title, body.document)


@router.get("/{project_id}", operation_id="getProject", responses=NOT_FOUND)
def get_project(project_id: UUID, database: DatabaseSession, user: CurrentUser) -> ProjectResponse:
    project, document = _load_project(database, user.id, project_id)
    return _response(project, document)


@router.put("/{project_id}", operation_id="updateProject", responses={**NOT_FOUND, 409: {"model": ErrorResponse}})
def update_project(
    project_id: UUID, body: UpdateProjectInput, database: DatabaseSession, user: CurrentUser,
) -> ProjectResponse:
    if body.document is not None and body.document["id"] != str(project_id):
        raise ApiError(422, "PROJECT_DOCUMENT_MISMATCH", "画布文档编号与项目不符。")
    changes = {"version": Project.version + 1, "updated_at": func.now()}
    if body.title is not None:
        changes["title"] = body.title
    updated = database.scalar(
        update(Project)
        .where(Project.id == project_id, Project.owner_id == user.id, Project.version == body.version)
        .values(**changes)
        .returning(Project)
    )
    if updated is None:
        owner_version = database.scalar(
            select(Project.version).where(Project.id == project_id, Project.owner_id == user.id)
        )
        if owner_version is None:
            raise _not_found()
        raise ApiError(409, "PROJECT_VERSION_CONFLICT", "画布已有更新，请重新读取最新版本后再保存。")
    return _save_snapshot(database, updated, body.document)


@router.post("/{project_id}/duplicate", operation_id="duplicateProject", status_code=201, responses=NOT_FOUND)
def duplicate_project(
    project_id: UUID, database: DatabaseSession, user: CurrentUser, body: DuplicateProjectInput | None = None,
) -> ProjectResponse:
    original, document = _load_project(database, user.id, project_id)
    title = body.title if body is not None and body.title is not None else f"{original.title}（副本）"
    return _create_project(database, user.id, title, document)


@router.delete("/{project_id}", operation_id="deleteProject", status_code=204, responses=NOT_FOUND)
def delete_project(project_id: UUID, database: DatabaseSession, user: CurrentUser) -> Response:
    deleted = database.scalar(
        delete(Project).where(Project.id == project_id, Project.owner_id == user.id).returning(Project.id)
    )
    if deleted is None:
        raise _not_found()
    database.commit()
    return Response(status_code=204)


def _not_found() -> ApiError:
    return ApiError(404, "PROJECT_NOT_FOUND", "画布不存在或已删除。")


def _load_project(database: DatabaseSession, owner_id: UUID, project_id: UUID) -> tuple[Project, Document | None]:
    row = database.execute(_project_snapshots(owner_id).where(Project.id == project_id)).one_or_none()
    if row is None:
        raise _not_found()
    return row[0], row[1]


def _project_snapshots(owner_id: UUID):
    return (
        select(Project, ProjectVersion.document)
        .join(ProjectVersion, (ProjectVersion.project_id == Project.id) & (ProjectVersion.version == Project.version))
        .where(Project.owner_id == owner_id)
    )


def _create_project(
    database: DatabaseSession, owner_id: UUID, title: str, document: Document | None,
) -> ProjectResponse:
    project = Project(owner_id=owner_id, title=title, version=1)
    database.add(project)
    database.flush()
    return _save_snapshot(database, project, _detach_task_bindings(document))


def _save_snapshot(database: DatabaseSession, project: Project, document: Document | None) -> ProjectResponse:
    if document is not None:
        document = {
            **document, "id": str(project.id), "title": project.title,
            "createdAt": project.created_at.isoformat(), "updatedAt": project.updated_at.isoformat(),
        }
    database.add(ProjectVersion(
        project_id=project.id, version=project.version, title=project.title, document=document,
    ))
    result = _response(project, document)
    try:
        database.commit()
    except DataError as error:
        database.rollback()
        raise ApiError(422, "PROJECT_DOCUMENT_INVALID", "画布文档无法写入。") from error
    return result


def _response(project: Project, document: Document | None) -> ProjectResponse:
    return ProjectResponse(
        id=project.id, title=project.title, document=document, version=project.version,
        created_at=project.created_at, updated_at=project.updated_at,
    )


def _detach_task_bindings(document: Document | None) -> Document | None:
    if document is None:
        return None
    return {**document, "nodes": [_copy_node(node) for node in document["nodes"]]}


def _copy_node(node: dict) -> dict:
    if not isinstance(node.get("metadata"), dict):
        return node
    metadata = dict(node["metadata"])
    for key in ("tasks", "webVideoSubmissionId", "webVideoTask"):
        metadata.pop(key, None)

    slots: list[dict] = []
    primary = None
    for name, primary_key in (("images", "primaryImageId"), ("texts", "primaryTextId")):
        if not isinstance(metadata.get(name), list):
            continue
        copies = []
        for item in metadata[name]:
            if isinstance(item, dict):
                if item.get("status") == "loading":
                    item = dict(item)
                    has_image = name == "images" and bool(item.get("storageKey") or item.get("content"))
                    item["status"] = "success" if has_image else "idle"
                    item.pop("errorDetails", None)
                slots.append(item)
                if primary is None and metadata.get(primary_key) is not None and item.get("id") == metadata[primary_key]:
                    primary = item
            copies.append(item)
        metadata[name] = copies

    if metadata.get("status") == "loading":
        primary = primary or (slots[0] if slots else {})
        has_media = metadata.get("storageKey") or (
            node.get("type") in ("image", "video", "audio") and metadata.get("content")
        )
        metadata["status"] = primary.get("status") or ("success" if has_media else "idle")
        if metadata["status"] == "error" and primary.get("errorDetails"):
            metadata["errorDetails"] = primary["errorDetails"]
        else:
            metadata.pop("errorDetails", None)

    if isinstance(metadata.get("yumu"), dict):
        metadata["yumu"] = {
            key: value for key, value in metadata["yumu"].items()
            if key not in ("jobId", "pendingKey", "pendingQuoteId", "pendingPreviewId", "approvedPreviewId", "director")
        }
    return {**node, "metadata": metadata}
