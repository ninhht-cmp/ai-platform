FROM python:3.12-slim AS base
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

FROM base AS deps
COPY apps/ai-engine/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

FROM deps AS runtime
ENV SERVICE_NAME=ai-engine PORT=3001
COPY apps/ai-engine/src ./src
USER nobody
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s CMD wget -qO- http://localhost:3001/health || exit 1
CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "3001", "--workers", "2"]
