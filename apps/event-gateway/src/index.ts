import Fastify from "fastify";
import { App as SlackApp } from "@slack/bolt";
import { config, logger } from "@platform/config";
import { TypedProducer } from "@platform/queue";
import { handleMention } from "./handlers/mention.js";
import { handleReactionAdded } from "./handlers/reaction.js";
import { handleSlashCommand } from "./handlers/slash-command.js";

// =============================================================================
// Event Gateway — Entry Point
// Slack Bolt runs on port 3000 (receives Slack events)
// Fastify runs on port 3001 (health checks only)
// =============================================================================

const log = logger.child({ service: "event-gateway" });

async function bootstrap() {
  // ─── Kafka producer ────────────────────────────────────────────────────────
  const producer = new TypedProducer("event-gateway");
  await producer.connect();
  log.info("Kafka producer ready");

  // ─── Slack App ─────────────────────────────────────────────────────────────
  // Bolt manages its own HTTP server — handles /slack/events internally
  const slack = new SlackApp({
    token: config.SLACK_BOT_TOKEN,
    signingSecret: config.SLACK_SIGNING_SECRET,
  });

  // ─── Event Handlers ────────────────────────────────────────────────────────

  // @mention in any channel
  slack.event("app_mention", handleMention(producer));

  // Emoji reactions — 🎫 create ticket, 📝 summarize thread
  slack.event("reaction_added", handleReactionAdded(producer));

  // Slash commands
  slack.command("/jira", handleSlashCommand(producer));

  // Start Slack Bolt on port 3000 — this is what ngrok points to
  await slack.start(config.PORT);
  log.info({ port: config.PORT }, "Slack Bolt server started");

  // ─── Fastify (health check only) ───────────────────────────────────────────
  const fastify = Fastify({ logger: false });

  fastify.get("/health", async () => ({
    status: "ok",
    service: "event-gateway",
    timestamp: new Date().toISOString(),
  }));

  fastify.get("/ready", async () => ({
    status: "ready",
    kafka: "connected",
    slack: "connected",
  }));

  await fastify.listen({ port: 3001, host: "0.0.0.0" });
  log.info({ port: 3001 }, "Health check server started");

  // ─── Graceful shutdown ─────────────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    log.info({ signal }, "Shutting down gracefully");
    await slack.stop();
    await fastify.close();
    await producer.disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

bootstrap().catch((err) => {
  logger.error({ err }, "Failed to start event-gateway");
  process.exit(1);
});
