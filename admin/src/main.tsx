import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "sonner";
import { trpc } from "@admin/lib/trpc";
import App from "./App";
import "./admin.css";

const queryClient = new QueryClient({
  defaultOptions: {
    // An admin reads live numbers: no stale cache across tabs, one retry on a network blip.
    queries: {
      staleTime: 15_000,
      retry: (failureCount, error) => {
        const code = (error as { data?: { code?: string } } | null)?.data?.code;
        if (code === "FORBIDDEN" || code === "UNAUTHORIZED") return false;
        return failureCount < 1;
      },
      refetchOnWindowFocus: false,
    },
  },
});

// Same origin as the API, with the session cookie: no token ever lives in the page.
// Queries use POST method override so people searches (phones/names) never travel in URL query strings.
const client = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      methodOverride: "POST",
      fetch: (input, init) => fetch(input, { ...init, credentials: "include" }),
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter basename="/admin">
          <App />
          <Toaster dir="rtl" position="bottom-left" richColors closeButton />
        </BrowserRouter>
      </QueryClientProvider>
    </trpc.Provider>
  </StrictMode>,
);
