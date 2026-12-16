/**
 * The agent writes and parses through the app's own procedures, as the signed-in user, exactly as the call does
 * (api/services/voice/app-calls.ts): a recording from the chat or WhatsApp is the same as a typed one. The entry
 * points (api/boot.ts, api/server.ts) register the calls built from the router, which keeps the router out of this
 * module's import graph; tests register fakes.
 */
import type { AppRouter } from "../../router";
import type { VoiceAppCalls } from "../voice/brain/tools/types";
import type { CallIdentity } from "../voice/gateway/call-session";

/** The app's procedures as the signed-in user (receipts, speech, linking), for what VoiceAppCalls does not cover. */
export type AgentCaller = ReturnType<AppRouter["createCaller"]>;

let registered: VoiceAppCalls | null = null;
let callerFactory: ((identity: CallIdentity) => Promise<AgentCaller>) | null = null;

export function registerAgentApp(calls: VoiceAppCalls, caller?: (identity: CallIdentity) => Promise<AgentCaller>): void {
  registered = calls;
  if (caller) callerFactory = caller;
}

export async function agentCaller(identity: CallIdentity): Promise<AgentCaller> {
  if (!callerFactory) throw new Error("agent_caller_not_registered");
  return callerFactory(identity);
}

export function agentApp(): VoiceAppCalls {
  if (!registered) throw new Error("agent_app_not_registered");
  return registered;
}
