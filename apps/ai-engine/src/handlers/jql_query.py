"""
Handler: Natural Language → JQL query
Flow: ai.jql_query_request → AI converts NL to JQL → query Jira → format → reply Slack
"""

import uuid
from datetime import datetime

import httpx
import structlog
from aiokafka import AIOKafkaProducer
from anthropic import AsyncAnthropic
from slack_sdk.web.async_client import AsyncWebClient

from ..config import settings

log = structlog.get_logger()
anthropic = AsyncAnthropic(api_key=settings.ANTHROPIC_API_KEY)
slack = AsyncWebClient(token=settings.SLACK_BOT_TOKEN)

NL_TO_JQL_SYSTEM = """You are a Jira JQL expert for a software engineering team.
Convert the user's Vietnamese or English query into a valid JQL statement.

JQL reference:
- assignee = currentUser() or assignee = "accountId"
- status in ("To Do", "In Progress", "In Review", "Blocked", "Done")
- priority in (Critical, High, Medium, Low)
- sprint in openSprints()
- sprint in closedSprints()
- created >= -7d  (last 7 days)
- updated >= -1d  (updated today)
- issuetype in (Bug, Story, Task, Epic)
- labels = "label-name"
- project = "PROJECT_KEY"
- ORDER BY priority DESC, updated DESC

Rules:
- Output ONLY the JQL string, no explanation, no backticks
- If user says "của tôi" / "my" / "tôi" → use assignee = currentUser()
- If user says "hôm nay" / "today" → use updated >= -1d
- If user says "sprint này" / "current sprint" → use sprint in openSprints()
- If user says "bị block" / "blocked" → use status = Blocked
- Default ORDER BY updated DESC unless user specifies otherwise"""


async def handle_jql_query(payload: dict, producer: AIOKafkaProducer) -> None:
    user_id = payload.get("userId", "")
    user_query = payload.get("userQuery", "")
    channel = payload.get("channel", "")
    thread_ts = payload.get("threadTs")

    log.info("jql_query_started", user_id=user_id, query=user_query)

    # ─── 1. AI: Convert NL → JQL ──────────────────────────────────────────
    try:
        response = await anthropic.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=256,
            system=NL_TO_JQL_SYSTEM,
            messages=[{"role": "user", "content": f"Query: {user_query}"}],
        )
        jql = response.content[0].text.strip()
        log.debug("jql_generated", jql=jql)
    except Exception as exc:
        log.error("jql_generation_failed", error=str(exc))
        await _reply(channel, thread_ts, "❌ Không thể tạo JQL query.")
        return

    # ─── 2. Search Jira ───────────────────────────────────────────────────
    try:
        async with httpx.AsyncClient() as http:
            res = await http.get(
                f"{settings.JIRA_BASE_URL}/rest/api/3/search",
                auth=(settings.JIRA_USER_EMAIL, settings.JIRA_API_TOKEN),
                params={
                    "jql": jql,
                    "maxResults": 15,
                    "fields": "summary,status,priority,assignee,issuetype",
                },
                timeout=10.0,
            )
            res.raise_for_status()
            data = res.json()
    except Exception as exc:
        log.error("jira_search_failed", jql=jql, error=str(exc))
        await _reply(channel, thread_ts, f"❌ Jira search failed. JQL: `{jql}`")
        return

    issues = data.get("issues", [])
    total = data.get("total", 0)

    # ─── 3. Format and reply in Slack ─────────────────────────────────────
    if not issues:
        await _reply(channel, thread_ts, f"🔍 Không tìm thấy kết quả nào.\n_JQL: `{jql}`_")
        return

    status_emoji = {
        "To Do": "📋", "In Progress": "🔄", "In Review": "👀",
        "Blocked": "🚫", "Done": "✅",
    }
    priority_emoji = {"Critical": "🔴", "High": "🟠", "Medium": "🟡", "Low": "🟢"}

    lines = [f"🔍 *{total} kết quả* cho: _{user_query}_\n"]
    for issue in issues[:10]:
        f = issue.get("fields", {})
        key = issue.get("key", "")
        summary = f.get("summary", "")[:70]
        status = f.get("status", {}).get("name", "")
        priority = f.get("priority", {}).get("name", "Medium")
        assignee = f.get("assignee", {})
        assignee_name = assignee.get("displayName", "Unassigned") if assignee else "Unassigned"
        url = f"{settings.JIRA_BASE_URL}/browse/{key}"

        s_emoji = status_emoji.get(status, "📋")
        p_emoji = priority_emoji.get(priority, "⚪")

        lines.append(f"{s_emoji} {p_emoji} *<{url}|{key}>*: {summary}")
        lines.append(f"  └ {status} • {assignee_name}")

    if total > 10:
        lines.append(f"\n_...và {total - 10} kết quả khác_")

    lines.append(f"\n_JQL: `{jql}`_")

    await _reply(channel, thread_ts, "\n".join(lines))

    log.info("jql_query_completed", total=total, user_id=user_id)


async def _reply(channel: str, thread_ts: str | None, text: str) -> None:
    await slack.chat_postMessage(
        channel=channel,
        thread_ts=thread_ts,
        text=text,
        unfurl_links=False,
    )
