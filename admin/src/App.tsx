import React, { useState } from "react";
import { ThemeProvider } from "next-themes";
import { DirectionProvider } from "@radix-ui/react-direction";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LogOut, ShieldAlert } from "lucide-react";
import { adminTrpcClient, trpc } from "@admin/providers/trpc";
import { useAdminAuth } from "@admin/hooks/useAdminAuth";
import { AdminLogin } from "@admin/pages/AdminLogin";
import AdminDashboard from "@admin/pages/AdminDashboard";
import { Button } from "@admin/components/ui/button";
import { Card } from "@admin/components/ui/card";
import { Skeleton } from "@admin/components/ui/skeleton";
import { Toaster } from "@admin/components/ui/sonner";

class AdminErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-screen flex flex-col items-center justify-center p-6 bg-background text-foreground"
          dir="rtl"
        >
          <div className="max-w-lg w-full rounded-xl border border-destructive/30 bg-card p-6 shadow-sm space-y-4">
            <h1 className="text-xl font-bold text-destructive">
              حدث خطأ في لوحة الإدارة
            </h1>
            <pre className="text-xs bg-muted p-3 rounded-lg overflow-auto max-h-40 whitespace-pre-wrap">
              {this.state.error?.message}
            </pre>
            <button
              type="button"
              className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
              onClick={() => window.location.reload()}
            >
              إعادة تحميل
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AdminAuthGate() {
  const { user, isAdmin, isLoading, isLoggingIn, isLoggingOut, login, logout } =
    useAdminAuth();

  if (isLoading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6"
        dir="rtl"
      >
        <div className="w-full max-w-md space-y-4">
          <Skeleton className="h-12 w-48 mx-auto rounded-xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      </div>
    );
  }

  if (!user) {
    return <AdminLogin onLogin={login} isPending={isLoggingIn} />;
  }

  if (!isAdmin) {
    return (
      <div
        className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4"
        dir="rtl"
      >
        <Card className="p-8 text-center max-w-md border-rose-200 dark:border-rose-900/50 shadow-xl space-y-4">
          <ShieldAlert className="w-16 h-16 text-rose-500 mx-auto" />
          <h2 className="text-2xl font-black text-slate-800 dark:text-white">
            وصول غير مصرح
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            الحساب الحالي ({user.name}) لا يملك صلاحية الإدارة العليا.
          </p>
          <Button
            variant="outline"
            disabled={isLoggingOut}
            onClick={() => void logout()}
            className="w-full gap-2"
          >
            <LogOut className="w-4 h-4" />
            تسجيل الخروج من الحساب الحالي
          </Button>
        </Card>
      </div>
    );
  }

  return <AdminDashboard user={user} onLogout={logout} />;
}

export default function AdminApp() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            refetchOnWindowFocus: false,
            refetchOnReconnect: true,
          },
        },
      }),
  );

  return (
    <AdminErrorBoundary>
      <trpc.Provider client={adminTrpcClient} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
            <DirectionProvider dir="rtl">
              <AdminAuthGate />
              <Toaster position="top-center" richColors />
            </DirectionProvider>
          </ThemeProvider>
        </QueryClientProvider>
      </trpc.Provider>
    </AdminErrorBoundary>
  );
}
