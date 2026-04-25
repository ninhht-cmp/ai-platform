# AI Platform — Slack & Jira Integration

> Hệ thống AI tích hợp Slack và Jira, tự động hóa quy trình dev team.
> Xem [CLAUDE.md](./CLAUDE.md) để biết đầy đủ context và ADRs.

## Quick Start

```bash
# 1. Clone và setup
cp .env.example .env
# Điền các giá trị vào .env

# 2. Install everything
make setup

# 3. Start developing
make dev
```

## Services

| Service | Port | Ngôn ngữ | Vai trò |
|---------|------|----------|---------|
| `event-gateway` | 3000 | TypeScript | Nhận Slack events → Kafka |
| `ai-engine` | 3001 | Python | LLM processing |
| `jira-sync` | 3002 | TypeScript | Jira webhooks + notifications |
| `scheduler` | 3003 | TypeScript | Cron jobs |

## Shared Packages

| Package | Mô tả |
|---------|-------|
| `@platform/types` | Shared TypeScript types |
| `@platform/config` | Zod-validated env config + logger |
| `@platform/jira-client` | Jira REST wrapper (cache + retry) |
| `@platform/slack-client` | Slack WebAPI wrapper + Block Kit |
| `@platform/queue` | Typed Kafka producer/consumer |
| `@platform/ai-sdk` | Claude/Anthropic abstraction |

## Infrastructure (local)

```bash
make infra-up      # Start Redis, Kafka, PostgreSQL
make infra-down    # Stop
make kafka-topics  # List Kafka topics
make logs          # Tail all logs
```

Kafka UI: http://localhost:8080

## Development Commands

```bash
make dev             # Start all services
make dev-gateway     # Start only event-gateway
make dev-ai          # Start only ai-engine (Python)
make build           # Build all
make test            # Run all tests
make lint            # Lint
make typecheck       # TypeScript check
```

## Project Structure

```
ai-platform/
├── apps/
│   ├── event-gateway/   # Slack Bolt + webhook (TypeScript)
│   ├── ai-engine/       # LLM processing (Python/FastAPI)
│   ├── scheduler/       # Cron jobs (TypeScript)
│   └── jira-sync/       # Jira webhooks (TypeScript)
├── packages/@platform/
│   ├── types/           # Shared types
│   ├── config/          # Env validation
│   ├── jira-client/     # Jira API wrapper
│   ├── slack-client/    # Slack SDK wrapper
│   ├── queue/           # Kafka wrapper
│   └── ai-sdk/          # Claude wrapper
├── infra/               # K8s, Terraform, Docker
├── CLAUDE.md            # Full project context for AI assistants
└── docker-compose.yml   # Local dev infrastructure
```

## Slack Bot Setup

1. Tạo Slack App tại https://api.slack.com/apps
2. Enable **Event Subscriptions** → Request URL: `https://your-domain/slack/events`
3. Subscribe to bot events: `app_mention`, `reaction_added`
4. Enable **Slash Commands**: `/jira`
5. Copy Bot Token và Signing Secret vào `.env`

## Jira Webhook Setup

1. Jira Settings → System → WebHooks → Create WebHook
2. URL: `https://your-domain/webhook/jira`
3. Events: Issue Created, Issue Updated
4. JQL filter (optional): `project = ENG`

## License

Private — Internal use only.
