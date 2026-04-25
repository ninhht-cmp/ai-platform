"""
AI Engine — Entry Point
FastAPI app + Kafka consumer startup
All AI processing happens here: LLM calls, NLP, summarization
"""

import asyncio
import json
import os
import signal
from contextlib import asynccontextmanager

import structlog
from aiokafka import AIOKafkaConsumer, AIOKafkaProducer
from fastapi import FastAPI

from .config import settings
from .handlers.create_ticket import handle_create_ticket
from .handlers.jql_query import handle_jql_query
from .handlers.summarize import handle_summarize

log = structlog.get_logger()

# ─── Kafka Topics this service consumes ──────────────────────────────────────
CONSUMED_TOPICS = [
    "slack.reaction_added",
    "slack.mention",
    "ai.jql_query_request",
    "ai.summarize_request",
]

# ─── Global Kafka clients (shared across handlers) ────────────────────────────
kafka_consumer: AIOKafkaConsumer | None = None
kafka_producer: AIOKafkaProducer | None = None
consumer_task: asyncio.Task | None = None


# ─── Router: event type → handler function ───────────────────────────────────
async def route_event(event: dict, producer: AIOKafkaProducer) -> None:
    event_type = event.get("type")
    payload = event.get("payload", {})

    log.info("routing_event", event_type=event_type, event_id=event.get("eventId"))

    match event_type:
        case "slack.reaction_added":
            reaction = payload.get("reaction")
            if reaction == "ticket":
                await handle_create_ticket(payload, producer)
            elif reaction == "memo":
                await handle_summarize(
                    {"type": "thread_summary", "data": payload,
                     "replyChannel": payload.get("channel"),
                     "threadTs": payload.get("messageTs")},
                    producer,
                )

        case "slack.mention":
            # General mention — handled by summarize for now
            await handle_summarize(
                {"type": "thread_summary", "data": payload,
                 "replyChannel": payload.get("channel"),
                 "threadTs": payload.get("ts")},
                producer,
            )

        case "ai.jql_query_request":
            await handle_jql_query(payload, producer)

        case "ai.summarize_request":
            await handle_summarize(payload, producer)

        case _:
            log.warning("unknown_event_type", event_type=event_type)


# ─── Kafka consumer loop ──────────────────────────────────────────────────────
async def consume_events() -> None:
    global kafka_consumer
    kafka_consumer = AIOKafkaConsumer(
        *CONSUMED_TOPICS,
        bootstrap_servers=settings.KAFKA_BROKERS,
        group_id="ai-engine-group",
        auto_offset_reset="latest",
        enable_auto_commit=True,
        value_deserializer=lambda v: json.loads(v.decode("utf-8")),
    )

    await kafka_consumer.start()
    log.info("kafka_consumer_started", topics=CONSUMED_TOPICS)

    try:
        async for msg in kafka_consumer:
            try:
                await route_event(msg.value, kafka_producer)
            except Exception as exc:
                log.error(
                    "handler_failed",
                    topic=msg.topic,
                    event_id=msg.value.get("eventId"),
                    error=str(exc),
                    exc_info=True,
                )
    finally:
        await kafka_consumer.stop()


# ─── FastAPI lifespan (startup/shutdown) ──────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    global kafka_producer, consumer_task

    # Startup
    kafka_producer = AIOKafkaProducer(
        bootstrap_servers=settings.KAFKA_BROKERS,
        value_serializer=lambda v: json.dumps(v).encode("utf-8"),
        compression_type="gzip",
    )
    await kafka_producer.start()
    log.info("kafka_producer_started")

    consumer_task = asyncio.create_task(consume_events())
    log.info("ai_engine_started", service="ai-engine")

    yield  # ← app is running

    # Shutdown
    consumer_task.cancel()
    try:
        await consumer_task
    except asyncio.CancelledError:
        pass

    if kafka_producer:
        await kafka_producer.stop()

    log.info("ai_engine_stopped")


# ─── FastAPI app ──────────────────────────────────────────────────────────────
app = FastAPI(title="AI Engine", version="0.1.0", lifespan=lifespan)


@app.get("/health")
async def health():
    return {"status": "ok", "service": "ai-engine"}


@app.get("/ready")
async def ready():
    return {
        "status": "ready",
        "kafka_consumer": kafka_consumer is not None,
        "kafka_producer": kafka_producer is not None,
    }
