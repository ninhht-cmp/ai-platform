"""
Handler: Create Jira ticket from Slack reaction 🎫
Flow: slack.reaction_added (reaction=ticket) → read thread → AI extract → create Jira → reply Slack
"""

import json
import uuid
from datetime import datetime

import structlog
from aiokafka import AIOKafkaProducer
from anthropic import AsyncAnthropic
from slack_sdk.web.async_client import AsyncWebClient

from ..config import settings

log = structlog.get_logger()
anthropic = AsyncAnthropic(api_key=settings.ANTHROPIC_API_KEY)
slack = AsyncWebClient(token=settings.SLACK_BOT_TOKEN)


EXTRACT_SYSTEM_PROMPT = """You are a project management assistant helping a software engineering team.
Extract a Jira issue from the provided Slack message/thread.
Be concise, professional, and actionable.
Always respond with valid JSON only — no markdown, no explanation."""

EXTRACT_SCHEMA = """{
  "title": "string — short actionable summary, under 80 chars",
  "description": "string — detailed description in markdown with ## sections if needed",
  "priority": "Critical | High | Medium | Low",
  "issueType": "Bug | Task | Story | Spike",
  "labels": ["string"],
  "storyPoints": "number | null — estimate in story points if inferable"
}"""


async def handle_create_ticket(payload: dict, producer: AIOKafkaProducer) -> None:
    channel = payload.get("channel", "")
    message_ts = payload.get("messageTs", "")
    requested_by = payload.get("userId", "")

    log.info("create_ticket_started", channel=channel, message_ts=message_ts)

    # ─── 1. Read the Slack thread ──────────────────────────────────────────
    try:
        thread_result = await slack.conversations_replies(
            channel=channel, ts=message_ts, limit=50
        )
        messages = thread_result.get("messages", [])
        thread_text = "\n".join(
            f"[{m.get('username') or m.get('user', 'unknown')}]: {m.get('text', '')}"
            for m in messages
            if m.get("type") == "message"
        )
    except Exception as exc:
        log.error("failed_to_read_thread", error=str(exc))
        await _reply_error(channel, message_ts, "Không thể đọc thread.")
        return

    if not thread_text.strip():
        await _reply_error(channel, message_ts, "Thread không có nội dung.")
        return

    # ─── 2. AI: Extract issue details ─────────────────────────────────────
    try:
        response = await anthropic.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=1024,
            system=f"{EXTRACT_SYSTEM_PROMPT}\n\nRespond with JSON matching:\n{EXTRACT_SCHEMA}",
            messages=[
                {
                    "role": "user",
                    "content": f"Extract a Jira issue from this Slack conversation:\n\n{thread_text}",
                }
            ],
        )
        raw_json = response.content[0].text.strip()
        # Strip markdown fences if Claude added them
        raw_json = raw_json.removeprefix("```json").removeprefix("```").removesuffix("```").strip()
        extracted = json.loads(raw_json)
    except Exception as exc:
        log.error("ai_extraction_failed", error=str(exc))
        await _reply_error(channel, message_ts, "AI không thể xử lý nội dung này.")
        return

    # ─── 3. Create Jira issue via REST ────────────────────────────────────
    try:
        import httpx

        async with httpx.AsyncClient() as http:
            jira_response = await http.post(
                f"{settings.JIRA_BASE_URL}/rest/api/3/issue",
                auth=(settings.JIRA_USER_EMAIL, settings.JIRA_API_TOKEN),
                json={
                    "fields": {
                        "summary": extracted["title"],
                        "description": {
                            "type": "doc",
                            "version": 1,
                            "content": [
                                {
                                    "type": "paragraph",
                                    "content": [{"type": "text", "text": extracted["description"]}],
                                }
                            ],
                        },
                        "issuetype": {"name": extracted.get("issueType", "Task")},
                        "priority": {"name": extracted.get("priority", "Medium")},
                        "project": {"key": settings.JIRA_DEFAULT_PROJECT},
                        "labels": extracted.get("labels", []),
                    }
                },
                timeout=10.0,
            )
            jira_response.raise_for_status()
            issue = jira_response.json()
    except Exception as exc:
        log.error("jira_create_failed", error=str(exc))
        await _reply_error(channel, message_ts, "Không thể tạo Jira ticket.")
        return

    issue_key = issue.get("key", "")
    issue_url = f"{settings.JIRA_BASE_URL}/browse/{issue_key}"

    log.info("jira_issue_created", issue_key=issue_key, requested_by=requested_by)

    # ─── 4. Reply in Slack thread ──────────────────────────────────────────
    priority_emoji = {"Critical": "🔴", "High": "🟠", "Medium": "🟡", "Low": "🟢"}
    emoji = priority_emoji.get(extracted.get("priority", "Medium"), "⚪")

    await slack.chat_postMessage(
        channel=channel,
        thread_ts=message_ts,
        text=f"✅ Tạo xong ticket {issue_key}",
        blocks=[
            {
                "type": "header",
                "text": {"type": "plain_text", "text": f"✅ Ticket created: {issue_key}"},
            },
            {
                "type": "section",
                "text": {"type": "mrkdwn", "text": f"*<{issue_url}|{extracted['title']}>*"},
                "fields": [
                    {"type": "mrkdwn", "text": f"*Priority*\n{emoji} {extracted.get('priority', 'Medium')}"},
                    {"type": "mrkdwn", "text": f"*Type*\n{extracted.get('issueType', 'Task')}"},
                ],
            },
            {
                "type": "context",
                "elements": [
                    {"type": "mrkdwn", "text": f"Created by <@{requested_by}> via AI 🤖"}
                ],
            },
        ],
    )

    # ─── 5. Publish to ai.response topic for audit ────────────────────────
    event = {
        "eventId": str(uuid.uuid4()),
        "timestamp": datetime.utcnow().isoformat(),
        "sourceService": "ai-engine",
        "type": "ai.response",
        "payload": {
            "targetChannel": channel,
            "threadTs": message_ts,
            "text": f"Created {issue_key}",
            "requestEventId": payload.get("eventId", ""),
        },
    }
    await producer.send_and_wait("ai.response", value=event)


async def _reply_error(channel: str, thread_ts: str, msg: str) -> None:
    await slack.chat_postMessage(
        channel=channel,
        thread_ts=thread_ts,
        text=f"❌ {msg}",
    )
