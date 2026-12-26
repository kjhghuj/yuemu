from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import AwareDatetime, BaseModel
from sqlalchemy import select, func

from app.admin.access import Admin, audit
from app.api.errors import ApiError
from app.auth.session import CurrentUser
from app.database.models import Announcement, MembershipOrder, MembershipPlan, MessageState, User
from app.database.session import DatabaseSession

router = APIRouter()
admin = APIRouter()


class Notice(BaseModel):
    title: str
    body: str
    audience: Literal["全站", "已登录", "非会员", "有效会员", "指定等级", "指定用户"]
    accounts: list[UUID] = []
    tier: UUID | None = None
    target: Literal["", "/account", "/billing", "/recharge", "/membership", "/history", "/canvas"]
    start: AwareDatetime | None = None
    end: AwareDatetime | None = None
    banner: bool
    pinned: bool
    publish: bool
    replaces: UUID | None = None


def phase(row, now):
    if row.withdrawn:
        return "已撤回"
    if not row.published:
        return "草稿"
    content = Notice.model_validate(row.content)
    if content.end and content.end <= now:
        return "已到期"
    return "预约中" if content.start and content.start > now else "生效中"


@admin.get("/announcements")
def listing(database: DatabaseSession):
    now = datetime.now(UTC)
    reads = dict(database.execute(select(MessageState.key, func.count()).where(
        MessageState.seen).group_by(MessageState.key)).all())
    tiers = {}
    for plan in database.scalars(select(MembershipPlan).order_by(MembershipPlan.created)):
        tiers[str(plan.tier)] = plan.terms["name"]
    return dict(tiers=tiers, items=[dict(**a.content, id=a.id, status=phase(a, now),
                                       reads=reads.get(str(a.id), 0))
        for a in database.scalars(select(Announcement).order_by(Announcement.created.desc()))])


def withdraw(database, key):
    row = database.get(Announcement, key, with_for_update=True)
    if not row or row.withdrawn:
        raise ApiError(409, "NOTICE_CHANGED", "公告已变更，请刷新。")
    row.withdrawn = True


@admin.post("/announcements/{key}/withdraw")
def remove(key: UUID, database: DatabaseSession, user: Admin):
    withdraw(database, key)
    audit(database, user, "撤回公告", str(key))
    database.commit()


@admin.post("/announcements")
def save(body: Notice, database: DatabaseSession, user: Admin):
    if not body.title.strip() or not body.body.strip() or (
            body.end and body.end <= (body.start or datetime.now(UTC))):
        raise ApiError(422, "INVALID_NOTICE", "请检查标题、正文与生效时间。")
    if body.audience == "指定等级" and not database.scalar(
            select(MembershipPlan.id).where(MembershipPlan.tier == body.tier)):
        raise ApiError(422, "INVALID_TIER", "请选择会员等级。")
    if body.audience == "指定用户" and (not body.accounts or set(database.scalars(
            select(User.id).where(User.id.in_(body.accounts)))) != set(body.accounts)):
        raise ApiError(422, "INVALID_USERS", "请核对用户编号。")
    if body.replaces:
        prior = database.get(Announcement, body.replaces, with_for_update=True)
        if prior and (body.publish or not prior.published):
            withdraw(database, prior.id)
    row = Announcement(content=body.model_dump(mode="json"), published=body.publish)
    database.add(row)
    database.flush()
    audit(database, user, "发布公告" if body.publish else "保存公告草稿", str(row.id))
    database.commit()


def notices(db, owner=None):
    now = datetime.now(UTC)
    tier = None
    if owner:
        tier = db.scalar(select(MembershipPlan.tier).join(MembershipOrder, MembershipOrder.plan == MembershipPlan.id)
                         .where(MembershipOrder.owner == owner, ~MembershipOrder.closed,
                                MembershipOrder.starts <= now, MembershipOrder.ends > now))
    items = []
    for row in db.scalars(select(Announcement).where(Announcement.published, ~Announcement.withdrawn)):
        if phase(row, now) != "生效中":
            continue
        n = Notice.model_validate(row.content)
        if n.audience != "全站" and not (owner and (
            n.audience == "已登录" or n.audience == "指定用户" and owner in n.accounts
            or n.audience == "非会员" and not tier or n.audience == "有效会员" and tier
            or n.audience == "指定等级" and tier and tier == n.tier
        )):
            continue
        items.append(dict(key=str(row.id), category="公告", title=n.title, body=n.body, target=n.target,
                          banner=n.banner, pinned=n.pinned, created=n.start or row.created))
    return sorted(items, key=lambda item: (item["pinned"], item["created"]), reverse=True)


@router.get("/announcements")
def public(database: DatabaseSession):
    return notices(database)
