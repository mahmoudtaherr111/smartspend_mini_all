import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import type { AppRouter } from "../../../api/router";

export const trpc = createTRPCReact<AppRouter>();

export const ADMIN_AUTH_TOKEN_KEY = "admin_auth_token";
export const ADMIN_SESSION_EXPIRED_EVENT = "smartspend_admin:session-expired";

export function friendlyAdminHttpError(status: number) {
  if (status === 401) return "انتهت الجلسة الإدارية. سجل الدخول مرة أخرى.";
  if (status === 403) return "ليس لديك صلاحية تنفيذ هذه العملية.";
  if (status === 404) return "المسار المطلوب غير موجود في الخادم.";
  if (status === 429) return "طلبات كثيرة خلال وقت قصير. انتظر لحظة وحاول مرة أخرى.";
  if (status >= 500) return "حدث خطأ في الخادم. حاول مرة أخرى بعد قليل.";
  return "تعذر إتمام الطلب. راجع البيانات وحاول مرة أخرى.";
}

const _viteMeta = (import.meta as unknown as { env?: Record<string, string> })?.env;
const _viteApiUrl = _viteMeta?.["VITE_API_URL"]?.replace(/\/+$/, "");
const API_BASE_URL = _viteApiUrl ? `${_viteApiUrl}/api/trpc` : "/api/trpc";

export function getAdminTrpcHeaders(): Record<string, string> {
  const token =
    typeof localStorage !== "undefined"
      ? localStorage.getItem(ADMIN_AUTH_TOKEN_KEY)
      : null;
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function handleAdminSessionExpired(source: string) {
  let hadToken = false;
  try {
    if (typeof localStorage !== "undefined") {
      hadToken = Boolean(localStorage.getItem(ADMIN_AUTH_TOKEN_KEY));
      if (hadToken) {
        localStorage.removeItem(ADMIN_AUTH_TOKEN_KEY);
      }
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }

  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent(ADMIN_SESSION_EXPIRED_EVENT, {
          detail: { timestamp: Date.now(), source, hadToken },
        }),
      );
    } catch {
      // Ignore event dispatch errors
    }
  }
}

export const adminTrpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: API_BASE_URL,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        let requestUrl =
          typeof input === "string" ? input : (input as Request).url;
        try {
          const base =
            typeof window !== "undefined"
              ? window.location.origin
              : "http://localhost:5174";
          requestUrl = new URL(requestUrl, base).toString();
        } catch {
          // Keep original URL if normalization fails
        }

        let response: Response;
        try {
          response = await fetch(requestUrl as RequestInfo, {
            ...(init ?? {}),
            credentials: "include",
          });
        } catch {
          throw new Error("تعذر الاتصال بالخادم. تأكد من الاتصال وجرب مرة أخرى.");
        }

        if (response.status === 401) {
          handleAdminSessionExpired(requestUrl);
        }

        const text = await response.text();
        try {
          const parsed = JSON.parse(text);
          const has401 = Array.isArray(parsed)
            ? parsed.some(
                (item: { error?: { data?: { code?: string; httpStatus?: number } } }) =>
                  item?.error?.data?.code === "UNAUTHORIZED" ||
                  item?.error?.data?.httpStatus === 401,
              )
            : parsed?.error?.data?.code === "UNAUTHORIZED" ||
              parsed?.error?.data?.httpStatus === 401;

          if (has401 && response.status !== 401) {
            handleAdminSessionExpired(requestUrl);
          }

          return new Response(text, {
            status: response.status,
            headers: new Headers(response.headers as unknown as HeadersInit),
          });
        } catch {
          if (!response.ok) {
            throw new Error(friendlyAdminHttpError(response.status));
          }
          throw new Error("وصل رد غير متوقع من الخادم. حاول تحديث الصفحة.");
        }
      },
      headers() {
        return getAdminTrpcHeaders();
      },
    }),
  ],
});
