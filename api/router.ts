import { router } from "./middleware";
import { adminConsoleRouter } from "./admin-console-router";
import { aiSetupRouter } from "./ai-setup-router";
import { appConfigRouter } from "./app-config-router";
import { authRouter } from "./auth-router";
import { localAuthRouter } from "./local-auth-router";
import { expenseRouter } from "./expense-router";
import { taxonomyRouter } from "./taxonomy-router";
import { aiRouter } from "./ai-router";
import { analyticsRouter } from "./analytics-router";
import { adminRouter } from "./admin-router";
import { adminWhatsappRouter } from "./admin-whatsapp-router";
import { privacyRouter } from "./privacy-router";
import { whatsappRouter } from "./whatsapp-router";
import { adminAgentRouter } from "./admin-agent-router";
import { supportRouter } from "./support-router";
import { exportRouter } from "./export-router";
import { sessionRouter } from "./session-router";
import { proRouter } from "./pro-router";
import { adsRouter } from "./ads-router";
import { seoRouter } from "./seo-router";
import { profileRouter } from "./profile-router";
import { walletRouter } from "./wallet-router";
import { imageRouter } from "./image-router";
import { goalsRouter } from "./goals-router";
import { webauthnRouter } from "./webauthn-router";
import { chatRouter } from "./chat-router";
import { businessRouter } from "./business-router";
import { budgetRouter } from "./budget-router";
import { voiceRouter } from "./voice-router";
import { assistantRouter } from "./assistant-router";
import { coachRouter } from "./coach-router";
import { commitmentsRouter } from "./commitments-router";
import { captureRouter } from "./capture-router";
import { captureAdminRouter } from "./capture-admin-router";
import { clientReportRouter } from "./client-report-router";
import { staffAccessRouter } from "./staff-access-router";

export const appRouter = router({
  adminConsole: adminConsoleRouter,
  aiSetup: aiSetupRouter,
  appConfig: appConfigRouter,
  clientReport: clientReportRouter,
  auth: authRouter,
  localAuth: localAuthRouter,
  expense: expenseRouter,
  taxonomy: taxonomyRouter,
  ai: aiRouter,
  analytics: analyticsRouter,
  admin: adminRouter,
  adminWhatsapp: adminWhatsappRouter,
  privacy: privacyRouter,
  whatsapp: whatsappRouter,
  adminAgent: adminAgentRouter,
  support: supportRouter,
  export: exportRouter,
  session: sessionRouter,
  pro: proRouter,
  ads: adsRouter,
  seo: seoRouter,
  profile: profileRouter,
  wallet: walletRouter,
  image: imageRouter,
  goals: goalsRouter,
  budget: budgetRouter,
  webauthn: webauthnRouter,
  chat: chatRouter,
  business: businessRouter,
  voice: voiceRouter,
  assistant: assistantRouter,
  coach: coachRouter,
  commitments: commitmentsRouter,
  capture: captureRouter,
  captureAdmin: captureAdminRouter,
  staffAccess: staffAccessRouter,
});

export type AppRouter = typeof appRouter;
