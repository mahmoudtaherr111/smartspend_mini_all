/**
 * Receipt payload guards shared by `api/image-router.ts` and receipt tests.
 * The multimodal extraction and verification live in `api/lib/receipts/`.
 */
import type { ReceiptV2Payload } from "../../contracts/receipts";

export interface ReceiptParseResult {
  amount: number;
  description: string;
  category: string;
  subCategory: string;
  type: "income" | "expense" | "transfer" | "investment";
  direction?: "incoming" | "outgoing";
  confidence: number;
  merchant?: string | null;
  ocrText?: string;
  tokensUsed: number;
  parsedBy: string;
  /** A client asking the server to save still needs explicit review of this receipt. */
  requiresReview?: boolean;
  purpose?: { category: string; sub: string };
  receiptV2?: ReceiptV2Payload;
}

/** The largest image, as base64 without its data-URI prefix, that is read. `image.parseReceipt` refuses larger ones. */
export const MAX_IMAGE_BASE64_CHARS = 4_500_000;

export function stripDataUri(base64: string): string {
  return base64.includes(",") ? base64.split(",")[1]! : base64;
}

/**
 * The image without its data-URI prefix. A payload over the cap is refused: cutting base64 short, which this used to
 * do, sends the model a broken image that it may still read a wrong amount from.
 */
export function guardImagePayloadSize(base64: string): string {
  const pure = stripDataUri(base64);
  if (pure.length > MAX_IMAGE_BASE64_CHARS) throw new RangeError("receipt_image_too_large");
  return pure;
}
