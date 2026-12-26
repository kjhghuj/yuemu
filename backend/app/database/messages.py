from sqlalchemy.dialects.postgresql import insert

from app.database.models import Message


def notify(db, owner, key, category, title, body, target):
    db.execute(insert(Message).values(owner=owner, key=key, category=category, title=title,
                                      body=body, target=target).on_conflict_do_nothing())
