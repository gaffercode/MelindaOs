#!/usr/bin/env node
/**
 * Print a new MCP token and its SHA-256 for one MelindaOS Ops bot.
 *
 *   node scripts/mcp-agent-token.mjs mel-finance-ops
 *
 * Run this on your own machine. The raw token is printed once to stdout. Store it only in that bot's platform secret.
 * Store only the hash in MELINDAOS_MCP_MEL_*_TOKEN_HASH (see dashboard/.env.example). Do not commit either value, and
 * do not paste the token into chat, a prompt, or a ticket.
 *
 * The env names below must stay the same as OPS_BOT_TOKEN_ENV in lib/mcp/agents.ts.
 */
import { createHash, randomBytes } from "node:crypto";

const AGENTS = {
  "mel-exec-ops": "MELINDAOS_MCP_MEL_EXEC_OPS_TOKEN_HASH",
  "mel-finance-ops": "MELINDAOS_MCP_MEL_FINANCE_OPS_TOKEN_HASH",
  "mel-hospital-ops": "MELINDAOS_MCP_MEL_HOSPITAL_OPS_TOKEN_HASH",
  "mel-quality-ops": "MELINDAOS_MCP_MEL_QUALITY_OPS_TOKEN_HASH",
  "mel-medical-ops": "MELINDAOS_MCP_MEL_MEDICAL_OPS_TOKEN_HASH",
  "mel-legal-ops": "MELINDAOS_MCP_MEL_LEGAL_OPS_TOKEN_HASH",
  "mel-people-ops": "MELINDAOS_MCP_MEL_PEOPLE_OPS_TOKEN_HASH",
  "mel-claims-ops": "MELINDAOS_MCP_MEL_CLAIMS_OPS_TOKEN_HASH",
  "mel-service-ops": "MELINDAOS_MCP_MEL_SERVICE_OPS_TOKEN_HASH",
  "mel-media-ops": "MELINDAOS_MCP_MEL_MEDIA_OPS_TOKEN_HASH",
};

const agentId = process.argv[2];
if (!agentId || !Object.hasOwn(AGENTS, agentId)) {
  console.error(`Usage: node scripts/mcp-agent-token.mjs <agent-id>`);
  console.error(`Agents: ${Object.keys(AGENTS).join(", ")}`);
  process.exit(1);
}

const token = randomBytes(32).toString("base64url");
const sha256 = createHash("sha256").update(token).digest("hex");
console.log(`agent: ${agentId}`);
console.log(`env: ${AGENTS[agentId]}`);
console.log(`sha256: ${sha256}`);
console.log(`token: ${token}`);
console.log("Store the hash in the env var above. Store the token only in the bot platform. Do not commit either.");
