import { z } from "zod";
import { router, receiptsProcedure } from "./middleware";
import { TRPCError } from "@trpc/server";
import { env } from "./lib/env";
import {
  loadSystemConfig,
  assertAiBudget,
  assertAiBudgetRemaining,
  clampOutputTokens,
  trackAiTokens,
  asPlan,
  type AiBudget,
  type AiUsageUser,
} from "./lib/ai-usage-policy";
import {
  MAX_IMAGE_BASE64_CHARS,
  parseReceiptWithVision,
  reconcileReceiptReading,
  stripDataUri,
  validatedReceiptEvidence,
} from "./lib/receipt-image-parser";
import { verifyImageMagicBytes } from "./lib/image-magic-bytes";
import { recordGeminiCall, recordModelCalls } from "./lib/ai-ledger";
import { budgetReading, ordinaryReadingReserve } from "./services/recording/read-sentence";
import { resolveFeatureRoutes } from "./lib/feature-routes";
import { loadReadingContext } from "./lib/understanding/context";
import { understand, UnderstandingUnavailableError } from "./lib/understanding/engine";
import { resolveUnderstandingRoutes } from "./lib/understanding/routes";

interface ReceiptImage {
  imageBase64: string;
  mimeType: string;
  apiKey: string;
  modelName: string;
  maxTokens: number;
}

async function readReceiptWithUnderstanding(
  user: AiUsageUser,
  image: ReceiptImage,
  settings: Record<string, string>,
  budget: AiBudget,
) {
  const vision = await parseReceiptWithVision(
    image.imageBase64, image.mimeType, image.apiKey, image.modelName, image.maxTokens,
  );
  recordGeminiCall(user, "image", image.modelName, vision.visionUsage);
  let tokensUsed = vision.tokensUsed;
  try {
    const evidence = validatedReceiptEvidence(vision);
    if (!evidence) return null;

    const [context, resolvedRoutes] = await Promise.all([
      loadReadingContext(user),
      resolveUnderstandingRoutes(asPlan(user.plan), settings),
    ]);
    const remaining = budget.remaining === Number.MAX_SAFE_INTEGER
      ? budget.remaining
      : Math.max(0, budget.remaining - vision.tokensUsed);
    const { routes, maxOutputTokens } = budgetReading(evidence.text, context, settings, resolvedRoutes, { ...budget, remaining });
    const reading = await understand({ text: evidence.text, context, settings, routes, maxOutputTokens }).catch((err: unknown) => {
      if (err instanceof UnderstandingUnavailableError) {
        const last = err.attempts.at(-1);
        tokensUsed += err.tokens.totalTokens;
        recordModelCalls(user, "image", err.attempts, { model: last?.model, tokens: err.tokens.totalTokens, providerSlug: last?.slug });
      }
      throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "مش قادرين نقرا الإيصال دلوقتي. جرّب كمان شوية.", cause: err });
    });
    const { usage } = reading;
    tokensUsed += usage.totalTokens;
    recordModelCalls(user, "image", usage.attempts, { model: usage.model, tokens: usage.totalTokens, providerSlug: usage.servedBy ?? undefined });
    return reconcileReceiptReading(evidence.receipt, reading);
  } finally {
    // Keep one image usage event per receipt for the burst guard, with separate costs per provider call.
    if (tokensUsed > 0) await trackAiTokens(user, tokensUsed, "image", image.modelName);
  }
}

export const imageRouter = router({
  parseReceipt: receiptsProcedure
    .input(
      z.object({
        imageBase64: z.string().min(100),
        mimeType: z.string().default("image/jpeg"),
        ocrTextHint: z.string().max(2000).optional(),
        saveExpense: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // The same cap the parser reads up to, so an image is refused here rather than cut short there.
      if (stripDataUri(input.imageBase64).length > MAX_IMAGE_BASE64_CHARS) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "الصورة كبيرة أوي. صوّرها تاني بجودة أقل وجرّب.",
        });
      }

      // Security Boundary (R8): Binary signature (magic bytes) verification
      const rawBase64 = input.imageBase64.includes(",")
        ? input.imageBase64.split(",")[1]!
        : input.imageBase64;
      const imageBuffer = Buffer.from(rawBase64, "base64");
      const magicResult = verifyImageMagicBytes(imageBuffer);
      if (!magicResult.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Invalid image format: binary signature verification failed. Only JPEG, PNG, and WebP are permitted.",
        });
      }

      const cfg = await loadSystemConfig();
      const estimated = 900;
      const budget = await assertAiBudget(ctx.user, "image", estimated, cfg);
      // The console's first Gemini model for «قراءة صور الإيصالات» (reading an image needs Gemini today), else the
      // server's Gemini key with the default model.
      const ocrRoutes = await resolveFeatureRoutes("ocr", ctx.user.plan, cfg.ai_model_pro || env.GEMINI_MODEL_PRO || "gemini-3.8-flash", cfg);
      const vision = ocrRoutes.find((route) => route.protocol === "gemini");
      if (!vision) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "قراءة الإيصالات مش متاحة دلوقتي." });
      const apiKey = vision.apiKey;
      const modelName = vision.model;
      const maxTokens = clampOutputTokens(
        budget.perRequestMax,
        budget.remaining,
        estimated,
      );
      // Both calls before paying for the first: the image, then reading its text as a recording. Without this the
      // image was paid for and the reading could still be refused for lack of balance.
      assertAiBudgetRemaining(budget, estimated + maxTokens + ordinaryReadingReserve(cfg, budget.perRequestMax));

      const image = {
        imageBase64: input.imageBase64,
        mimeType: magicResult.mime || input.mimeType,
        apiKey,
        modelName,
        maxTokens,
      };
      const parsed = await readReceiptWithUnderstanding(ctx.user, image, cfg, budget);

      if (!parsed) {
        throw new TRPCError({
          code: "UNPROCESSABLE_CONTENT",
          message:
            "لم نتمكن من استخراج مبلغ أو فئة من الصورة. جرّب صورة أوضح أو أدخل العملية يدوياً.",
        });
      }

      let expenseId: number | null = null;
      if (input.saveExpense && !parsed.requiresReview) {
        const { createLedgerEntry } = await import("./services/ledger-writer");
        const created = await createLedgerEntry(
          { userId: ctx.user.id, userType: ctx.user.type },
          {
            type: parsed.type,
            amount: parsed.amount,
            purpose: parsed.purpose,
            category: parsed.category,
            subCategory: parsed.subCategory,
            description: parsed.description,
            rawText: parsed.ocrText || `[image] ${parsed.description}`,
            source: "image",
            date: new Date(),
            parsedMetadata: {
              parsedBy: parsed.parsedBy,
              merchant: parsed.merchant,
              confidence: parsed.confidence,
            },
          },
        );
        expenseId = created.id ?? null;
      }

      return {
        amount: parsed.amount,
        purpose: parsed.purpose,
        description: parsed.description,
        category: parsed.category,
        subCategory: parsed.subCategory,
        type: parsed.type,
        ocrText: parsed.ocrText ?? null,
        confidence: parsed.confidence,
        merchant: parsed.merchant,
        tokensUsed: parsed.tokensUsed,
        parsedBy: parsed.parsedBy,
        expenseId,
        saved: expenseId !== null,
      };
    }),
});
