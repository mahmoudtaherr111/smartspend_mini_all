/**
 * The live call's server side, assembled: Gemini Live engines with the admin's keys, a fresh brain per call, the
 * call rows in MySQL, the call state in Redis, and the `/api/voice/v2` socket. `createVoiceUpgradeHandler` is how
 * both server entry points (`api/boot.ts`, `api/server.ts`) route voice WebSocket upgrades.
 *
 * Keys (decision 0086): each call is admitted to one of the admin's Google projects (`voice_projects`, ./projects.ts)
 * and opens its sessions with that project's key for its whole life; with no project, `ai_api_key` (then
 * `ai_api_key_2` when the first cannot open a session for a reason other than quota) is the one `default` project.
 * The call's text models (analyst, market, summary) run on `ai_api_key_3` first.
 */
import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import { WebSocketServer, type WebSocket } from "ws";
import { VOICE_SOCKET_PATH } from "../../../../contracts/voice-protocol";
import { logApiKeyError } from "../../../lib/error-logger";
import { getSystemSettings } from "../../../lib/settings-cache";
import { createCallBrain, type VoiceAppCalls } from "../brain";
import { GeminiLiveEngine } from "../engine/gemini-live";
import { summarizeCall } from "../post-call";
import type { CallIdentity } from "./call-session";
import { mysqlCallPersistence } from "./persistence";
import {
  admitToProject,
  InputCounter,
  isVoiceStaff,
  keysForCall,
  projectOfCall,
  projectRefused,
  recordProjectInput,
  releaseProjectSeat,
} from "./projects";
import { countLine } from "./line-stats";
import { createVoiceSocketHandler } from "./socket";
import { deleteCallState, loadCallState, readCallState, saveCallState, saveTranscript, takeTicket } from "./store";
import type { TicketPayload } from "./start-call";
import { unifiedUser } from "../app-calls";
import { loadVoiceOverride, resolveVoiceEntitlements } from "../../entitlements/voice";

export interface VoiceGatewayOptions {
  appCalls: VoiceAppCalls;
  /** After a call ends; by default the post-call summary and facts (../post-call.ts). */
  onCallEnded?: (callId: string, identity: CallIdentity) => void;
}

/** A session opens in about a second (decision 0087); one that takes six is tried on another project. */
const SETUP_TIMEOUT_MS = 6_000;

const rememberCall = (callId: string) => {
  // Failures are recorded on the call and retried by the background sweep.
  void summarizeCall(callId).catch(() => undefined);
};

export function createVoiceGateway(
  options: VoiceGatewayOptions,
): (ws: WebSocket) => void {
  return createVoiceSocketHandler({
    sessionDeps: (identity) => {
      const callSeat = (model: string) => ({ model, callId: identity.callId, user: { id: identity.userId, type: identity.userType } });
      // New input this call sends, from each response's counts, added to its project's minute (decision 0086).
      const input = new InputCounter();
      /** The project the call last left; a retry that lands on the same one is not a move. */
      let left: string | null = null;
      return {
      createEngine: async () => {
        // The call's project was chosen when its seat was taken; its key opens the session.
        const [keys, projectId] = await Promise.all([keysForCall(identity.callId), projectOfCall(identity.callId)]);
        input.reset();
        return new GeminiLiveEngine({
          apiKeys: keys,
          setupTimeoutMs: SETUP_TIMEOUT_MS,
          // A project's failures are counted and alerted by projectRefused; the settings keys belong to the connectors page.
          onKeyFailure: (index, reason) => {
            if (projectId && projectId !== "default") return;
            void logApiKeyError("gemini", index === 0 ? "ai_api_key" : "ai_api_key_2", new Error(reason), identity.userId);
          },
        });
      },
      brain: createCallBrain({ app: options.appCalls }),
      seat: {
        async hold(model, joining) {
          const settings = await getSystemSettings();
          const currentUser = await unifiedUser(identity);
          // The call keeps the time and budget it was granted; a plan change ends it only when the new plan (or the
          // admin's kill switch or the user's override) no longer allows calls, never on an upgrade.
          identity.role = String(currentUser.role ?? "user");
          const entitlement = resolveVoiceEntitlements(
            currentUser,
            settings,
            { usedSecondsThisMonth: 0, spentTodayUsd: 0, spentMonthUsd: 0, tokensThisMonth: 0, callsToday: 0 },
            "",
            // The admin's exception for this user counts mid-call too (a user let in by it is not cut off).
            await loadVoiceOverride(currentUser).catch(() => null),
          );
          if (entitlement.killSwitch) return "stopped";
          if (!entitlement.enabled) return "not_allowed";
          const access = { plan: entitlement.plan, staff: isVoiceStaff(currentUser.role) };
          return (await admitToProject(callSeat(model), { live: !joining, access })).ok;
        },
        release: (model, keepUser) => releaseProjectSeat(callSeat(model), { keepUser }),
        // The project failed the call: it takes no calls, or is chosen last, and this call goes on, on another one.
        refused: async (model, failure) => {
          left = await projectOfCall(identity.callId);
          return projectRefused(callSeat(model), failure);
        },
        moved: () =>
          void projectOfCall(identity.callId)
            .then((id) => {
              if (id !== left) countLine("moved");
            })
            .catch(() => undefined),
        meter: (usage) => {
          const tokens = input.take(usage);
          void projectOfCall(identity.callId)
            .then((projectId) => recordProjectInput(projectId ?? "default", tokens))
            .catch(() => undefined);
        },
      },
      persistence: mysqlCallPersistence,
      saveState: saveCallState,
      loadState: loadCallState,
      readState: readCallState,
      deleteState: deleteCallState,
      saveTranscript,
      onEnded: (callId) => (options.onCallEnded ?? rememberCall)(callId, identity),
      };
    },
    takeTicket: (ticket) => takeTicket<TicketPayload>(ticket),
    loadState: loadCallState,
  });
}

export type VoiceUpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

/**
 * Routes a voice WebSocket upgrade to the call on exactly `/api/voice/v2` from an allowed origin; anything else is
 * refused. Both server entry points call it from their own `upgrade` listener.
 */
export function createVoiceUpgradeHandler(
  options: VoiceGatewayOptions & {
    isAllowedOrigin(origin: string | undefined): boolean;
  },
): VoiceUpgradeHandler {
  const current = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const handleVoiceV2WebSocket = createVoiceGateway(options);

  return (request, socket, head) => {
    const path = new URL(request.url || "", "http://localhost").pathname;
    const rawOrigin = request.headers.origin;
    if (path !== VOICE_SOCKET_PATH || !options.isAllowedOrigin(Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    current.handleUpgrade(request, socket, head, (ws) => handleVoiceV2WebSocket(ws));
  };
}
