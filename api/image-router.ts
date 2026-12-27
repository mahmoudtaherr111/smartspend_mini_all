import { z } from "zod";
import { parseReceiptOutputSchema } from "../contracts/mobile-outputs";
import { router, receiptsProcedure } from "./middleware";
import { TRPCError } from "@trpc/server";
import { businessDateKey } from "./lib/app-time";
import {
  loadSystemConfig,
  assertAiBudget,
  assertAiBudgetRemaining,
  clampOutputTokens,
  trackAiTokens,
} from "./lib/ai-usage-policy";
import {
  MAX_IMAGE_BASE64_CHARS,
  guardImagePayloadSize,
  stripDataUri,
} from "./lib/receipt-image-parser";
import { verifyImageMagicBytes } from "./lib/image-magic-bytes";
import { recordModelCalls } from "./lib/ai-ledger";
import { createLogger } from "./lib/log";
import { readReceipt, ReceiptUnavailableError } from "./lib/receipts/engine";
import { resolveReceiptRoutes } from "./lib/receipts/routes";
import type { ReceiptMeta } from "../contracts/receipts";

const log = createLogger("image-router");

/** Typical single-call multimodal input budget: ~774 image tiles + ~1,350 compact receipt prompt. */
const ESTIMATED_RECEIPT_INPUT_TOKENS = 2_200;

function toStoredReceiptMeta(receiptV2: NonNullable<import("../contracts/receipts").ReceiptV2Payload>): ReceiptMeta {
  return {
    receiptGroupId: receiptV2.receiptGroupId,
    mode: "single",
    docType: receiptV2.docType,
    merchant: receiptV2.merchant,
    receiptDate: receiptV2.receiptDate,
    paymentMethod: receiptV2.paymentMethod,
    receiptTotal: receiptV2.totals.finalTotal,
    subtotal: receiptV2.totals.subtotal,
    tax: receiptV2.totals.tax,
    serviceCharge: receiptV2.totals.serviceCharge,
    deliveryFee: receiptV2.totals.deliveryFee,
    discount: receiptV2.totals.discount,
    mathStatus: receiptV2.mathStatus,
    ...(receiptV2.items.length
      ? {
          items: receiptV2.items.map((item) => ({
            name: item.name,
            ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
            rawAmount: item.rawAmount,
            allocatedAmount: item.allocatedAmount,
            category: item.category,
            subCategory: item.subCategory,
          })),
        }
      : {}),
  };
}

export const imageRouter = router({
  parseReceipt: receiptsProcedure
    .input(
      z.object({
        imageBase64: z.string().min(100),
        mimeType: z.string().default("image/jpeg"),
        ocrTextHint: z.string().max(2000).optional(),
        saveExpense: z.boolean().default(true),
        /** The photo's own key: the same photo saved again is the same entry. */
        clientRequestId: z.string().min(1).max(64).optional(),
      }),
    )
    .output(parseReceiptOutputSchema)
    .mutation(async ({ ctx, input }) => {
      // The same cap the parser reads up to, so an image is refused here rather than cut short there.
      if (stripDataUri(input.imageBase64).length > MAX_IMAGE_BASE64_CHARS) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "الصورة كبيرة أوي. صوّرها تاني بجودة أقل وجرّب.",
        });
      }

      // Security Boundary (R8): Binary signature (magic bytes) verification
      const pureBase64 = guardImagePayloadSize(input.imageBase64);
      const imageBuffer = Buffer.from(pureBase64, "base64");
      const magicResult = verifyImageMagicBytes(imageBuffer);
      if (!magicResult.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Invalid image format: binary signature verification failed. Only JPEG, PNG, and WebP are permitted.",
        });
      }

      const cfg = await loadSystemConfig();
      const budget = await assertAiBudget(ctx.user, "image", ESTIMATED_RECEIPT_INPUT_TOKENS, cfg);
      const routes = await resolveReceiptRoutes(ctx.user.plan, cfg);
      if (!routes.length) {
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "قراءة الإيصالات مش متاحة دلوقتي.",
        });
      }

      const maxOutputTokens = clampOutputTokens(
        budget.perRequestMax,
        budget.remaining,
        ESTIMATED_RECEIPT_INPUT_TOKENS,
      );
      assertAiBudgetRemaining(budget, ESTIMATED_RECEIPT_INPUT_TOKENS + maxOutputTokens);

      let outcome;
      try {
        outcome = await readReceipt({
          imageBase64: pureBase64,
          mimeType: magicResult.mime || input.mimeType,
          routes,
          settings: cfg,
          maxOutputTokens,
        });
      } catch (err: unknown) {
        if (err instanceof ReceiptUnavailableError) {
          const last = err.attempts.at(-1);
          recordModelCalls(ctx.user, "image", err.attempts, {
            model: last?.model,
            tokens: err.tokens.totalTokens,
            providerSlug: last?.slug,
          });
          if (err.tokens.totalTokens > 0) {
            await trackAiTokens(ctx.user, err.tokens.totalTokens, "image", last?.model);
          }
          log.warn(
            {
              event: "receipt.unavailable",
              userId: ctx.user.id,
              userType: ctx.user.type,
              attempts: err.attempts.length,
              failures: err.attempts.map((a) => a.failure ?? (a.ok ? "unreadable" : "failed")),
            },
            "No provider could read the receipt",
          );
        }
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message: "مش قادرين نقرا الإيصال دلوقتي. جرّب كمان شوية.",
          cause: err,
        });
      }

      const { result, usage } = outcome;
      recordModelCalls(ctx.user, "image", usage.attempts, {
        model: usage.model,
        tokens: usage.totalTokens,
        providerSlug: usage.servedBy ?? undefined,
      });
      if (usage.totalTokens > 0) {
        await trackAiTokens(ctx.user, usage.totalTokens, "image", usage.model ?? undefined);
      }

      if (!result.ok) {
        throw new TRPCError({
          code: "UNPROCESSABLE_CONTENT",
          message: result.message,
        });
      }

      let expenseId: number | null = null;
      if (input.saveExpense && !result.requiresReview) {
        const { createLedgerEntry } = await import("./services/ledger-writer");
        const todayKey = businessDateKey();
        const entryDate =
          result.receiptV2.dateSuggested && result.receiptV2.dateSuggested !== todayKey
            ? new Date(`${result.receiptV2.dateSuggested}T12:00:00Z`)
            : new Date();
        const created = await createLedgerEntry(
          { userId: ctx.user.id, userType: ctx.user.type },
          {
            type: result.type,
            ...(result.direction ? { direction: result.direction } : {}),
            amount: result.amount,
            purpose: result.purpose,
            category: result.category,
            subCategory: result.subCategory,
            description: result.description,
            rawText: `[image] ${result.description}`,
            source: "image",
            date: entryDate,
            clientRequestId: input.clientRequestId,
            parsedMetadata: {
              parsedBy: "receipt:v2",
              merchant: result.merchant,
              confidence: result.confidence,
              receipt: toStoredReceiptMeta(result.receiptV2),
            },
          },
        );
        expenseId = created.id ?? null;
      }

      return {
        amount: result.amount,
        purpose: result.purpose,
        purposeLabels: result.purposeLabels,
        description: result.description,
        category: result.category,
        subCategory: result.subCategory,
        type: result.type,
        ...(result.direction ? { direction: result.direction } : {}),
        ocrText: null,
        confidence: result.confidence,
        merchant: result.merchant,
        tokensUsed: usage.totalTokens,
        parsedBy: "receipt:v2",
        expenseId,
        saved: expenseId !== null,
        receiptV2: result.receiptV2,
      };
    }),
});
