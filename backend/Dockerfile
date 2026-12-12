FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv/yumu

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml .
COPY app/ app/
RUN pip install --no-cache-dir .
COPY alembic.ini .
COPY migrations/ migrations/

USER 10001:10001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0"]
