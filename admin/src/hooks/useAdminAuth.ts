import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ADMIN_AUTH_TOKEN_KEY,
  ADMIN_SESSION_EXPIRED_EVENT,
  trpc,
} from "@admin/providers/trpc";

export interface AdminSessionUser {
  id: number;
  name: string;
  role: "user" | "moderator" | "admin";
  phone?: string | null;
  email?: string | null;
}

export function useAdminAuth() {
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();

  const localMeQuery = trpc.localAuth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  const oauthMeQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });

  const loginMutation = trpc.localAuth.login.useMutation();
  const localLogoutMutation = trpc.localAuth.logout.useMutation();
  const oauthLogoutMutation = trpc.auth.logout.useMutation();

  useEffect(() => {
    const onExpired = () => {
      utils.localAuth.me.setData(undefined, null);
      utils.auth.me.setData(undefined, null);
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, onExpired);
    return () => {
      window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, onExpired);
    };
  }, [utils]);

  const activeUser: AdminSessionUser | null =
    (localMeQuery.data as AdminSessionUser | null | undefined) ??
    (oauthMeQuery.data as AdminSessionUser | null | undefined) ??
    null;

  const isLoading = localMeQuery.isLoading || oauthMeQuery.isLoading;
  const isVerified = !isLoading && (localMeQuery.isFetched || oauthMeQuery.isFetched);

  const login = useCallback(
    async (phone: string, password: string) => {
      const res = await loginMutation.mutateAsync({ phone, password });
      if (res.user.role !== "admin") {
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(ADMIN_AUTH_TOKEN_KEY, res.token);
          }
          await localLogoutMutation.mutateAsync();
        } catch {
          // Best effort cleanup for rejected non-admin session
        } finally {
          if (typeof localStorage !== "undefined") {
            localStorage.removeItem(ADMIN_AUTH_TOKEN_KEY);
          }
        }
        throw new Error("هذا الحساب لا يملك صلاحية الإدارة العليا.");
      }

      if (typeof localStorage !== "undefined") {
        localStorage.setItem(ADMIN_AUTH_TOKEN_KEY, res.token);
      }
      await Promise.all([
        utils.localAuth.me.invalidate(),
        utils.auth.me.invalidate(),
      ]);
      return res.user;
    },
    [loginMutation, localLogoutMutation, utils],
  );

  const logout = useCallback(async () => {
    try {
      await Promise.allSettled([
        localLogoutMutation.mutateAsync(),
        oauthLogoutMutation.mutateAsync(),
      ]);
    } finally {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem(ADMIN_AUTH_TOKEN_KEY);
      }
      queryClient.clear();
      utils.localAuth.me.setData(undefined, null);
      utils.auth.me.setData(undefined, null);
    }
  }, [localLogoutMutation, oauthLogoutMutation, queryClient, utils]);

  return {
    user: activeUser,
    isAdmin: activeUser?.role === "admin",
    isLoading,
    isVerified,
    isLoggingIn: loginMutation.isPending,
    isLoggingOut: localLogoutMutation.isPending || oauthLogoutMutation.isPending,
    login,
    logout,
  };
}
