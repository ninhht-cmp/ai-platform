# =============================================================================
# AI Platform — Makefile
# Usage: make <target>
# =============================================================================

.PHONY: help setup dev build test lint clean infra-up infra-down infra-reset logs

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

# ─── Setup ────────────────────────────────────────────────────────────────────
setup: ## First-time project setup
	@echo "📦 Installing dependencies..."
	pnpm install
	@echo "🐳 Starting infrastructure..."
	docker compose up -d
	@echo "⏳ Waiting for services to be healthy..."
	sleep 10
	@echo "✅ Setup complete! Run 'make dev' to start developing."

# ─── Development ──────────────────────────────────────────────────────────────
dev: ## Start all services in dev mode
	pnpm turbo dev

dev-gateway: ## Start only event-gateway
	pnpm turbo dev --filter=event-gateway

dev-ai: ## Start only ai-engine (Python)
	cd apps/ai-engine && source .venv/bin/activate && uvicorn src.main:app --reload --port 3001

dev-scheduler: ## Start only scheduler
	pnpm turbo dev --filter=scheduler

dev-jira: ## Start only jira-sync
	pnpm turbo dev --filter=jira-sync

# ─── Build ────────────────────────────────────────────────────────────────────
build: ## Build all packages and apps
	pnpm turbo build

build-docker: ## Build all Docker images
	docker compose -f docker-compose.prod.yml build

# ─── Test ─────────────────────────────────────────────────────────────────────
test: ## Run all tests
	pnpm turbo test

test-watch: ## Run tests in watch mode
	pnpm turbo test -- --watch

# ─── Lint & Format ────────────────────────────────────────────────────────────
lint: ## Run ESLint
	pnpm turbo lint

format: ## Format all files with Prettier
	pnpm prettier --write "**/*.{ts,tsx,json,md,yml}"

typecheck: ## Run TypeScript type checking
	pnpm turbo typecheck

# ─── Infrastructure ───────────────────────────────────────────────────────────
infra-up: ## Start local infrastructure (Redis, Kafka, PostgreSQL)
	docker compose up -d
	@echo "✅ Infrastructure started"
	@echo "   Kafka UI: http://localhost:8080"
	@echo "   PostgreSQL: localhost:5432"
	@echo "   Redis: localhost:6379"

infra-down: ## Stop local infrastructure
	docker compose down

infra-reset: ## Reset all data (⚠️ destructive)
	docker compose down -v
	docker compose up -d

logs: ## Tail all infrastructure logs
	docker compose logs -f

logs-kafka: ## Tail Kafka logs only
	docker compose logs -f kafka

# ─── Kafka helpers ────────────────────────────────────────────────────────────
kafka-topics: ## List all Kafka topics
	docker compose exec kafka kafka-topics --bootstrap-server localhost:9092 --list

kafka-tail: ## Tail a topic (usage: make kafka-tail TOPIC=slack.mention)
	docker compose exec kafka kafka-console-consumer \
		--bootstrap-server localhost:9092 \
		--topic $(TOPIC) \
		--from-beginning

# ─── Cleanup ──────────────────────────────────────────────────────────────────
clean: ## Clean all build artifacts
	pnpm turbo clean
	find . -name "*.tsbuildinfo" -delete

clean-all: clean infra-reset ## Clean everything including Docker volumes

# ─── Python (ai-engine) ───────────────────────────────────────────────────────
python-setup: ## Setup Python venv for ai-engine
	cd apps/ai-engine && python -m venv .venv && \
		source .venv/bin/activate && \
		pip install -r requirements.txt

python-test: ## Run Python tests
	cd apps/ai-engine && source .venv/bin/activate && pytest -v
