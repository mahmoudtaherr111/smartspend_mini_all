/**
 * The agent writes and parses through the app's own procedures, as the signed-in user, exactly as the call does
 * (api/services/voice/app-calls.ts): a recording from the chat or WhatsApp is the same as a typed one. The entry
 * points (api/boot.ts, api/server.ts) register the calls built from the router, which keeps the router out of this
 * module's import graph; tests register fakes.
 */
import type { VoiceAppCalls } from "../voice/brain/tools/types";

let registered: VoiceAppCalls | null = null;

export function registerAgentApp(calls: VoiceAppCalls): void {
  registered = calls;
}

export function agentApp(): VoiceAppCalls {
  if (!registered) throw new Error("agent_app_not_registered");
  return registered;
}
