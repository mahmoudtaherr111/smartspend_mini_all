import { useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@admin/kit/button";
import { Input } from "@admin/kit/input";
import { Label } from "@admin/kit/label";
import { trpc } from "@admin/lib/trpc";

/** The console's own door: Google, or a phone account that has the admin role. */
export function SignIn({
  forbidden,
  networkBlocked = false,
  forbiddenMessage,
  onRetry,
}: {
  forbidden: boolean;
  networkBlocked?: boolean;
  forbiddenMessage?: string;
  onRetry?: () => void;
}) {
  const utils = trpc.useUtils();
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const login = trpc.localAuth.login.useMutation({
    onSuccess: () => {
      void utils.staffAccess.status.invalidate();
      void utils.adminConsole.session.invalidate();
    },
  });
  const logout = trpc.localAuth.logout.useMutation({
    onSuccess: () => window.location.reload(),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!phone.trim() || !password) return;
    login.mutate({ phone: phone.trim(), password });
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-sm rounded-2xl border bg-background p-6 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-emerald-600/10 text-emerald-700">
            <ShieldCheck className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-lg font-bold">إدارة SmartSpend</h1>
            <p className="text-sm text-muted-foreground">للفريق بس</p>
          </div>
        </div>

        {forbidden ? (
          <div className="space-y-4">
            <p className="text-sm">
              {forbiddenMessage || "الحساب ده مالوش صلاحية على لوحة الإدارة. ادخل بحساب تاني."}
            </p>
            {networkBlocked && onRetry ? (
              <Button variant="outline" className="w-full" onClick={onRetry}>
                جرّب تاني
              </Button>
            ) : (
              <Button variant="outline" className="w-full" onClick={() => logout.mutate()} disabled={logout.isPending}>
                اخرج وادخل بحساب تاني
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            <Button asChild className="w-full">
              <a href="/api/auth/google/start?next=/admin/">ادخل بحساب Google</a>
            </Button>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              أو برقم التليفون
              <span className="h-px flex-1 bg-border" />
            </div>
            <form className="space-y-3" onSubmit={submit}>
              <div className="space-y-1.5">
                <Label htmlFor="admin-phone">رقم التليفون</Label>
                <Input
                  id="admin-phone"
                  dir="ltr"
                  inputMode="tel"
                  autoComplete="username"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="admin-password">الباسورد</Label>
                <Input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              {login.error && <p className="text-sm text-destructive">{login.error.message}</p>}
              <Button type="submit" variant="outline" className="w-full" disabled={login.isPending}>
                ادخل
              </Button>
            </form>
          </div>
        )}
      </div>
    </main>
  );
}

/** Authenticator-app setup and verification before the admin console opens (decision 0100). */
export function StaffSecondStep({
  state,
  name,
  recoveryCodes,
  onEnrolled,
  onUnlocked,
}: {
  state: "needs_setup" | "needs_code";
  name: string;
  recoveryCodes: string[] | null;
  onEnrolled: (codes: string[]) => void;
  onUnlocked: () => void;
}) {
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);

  const beginSetup = trpc.staffAccess.beginSetup.useMutation({
    onSuccess: (data) => setSetup(data),
  });
  const confirmSetup = trpc.staffAccess.confirmSetup.useMutation({
    onSuccess: (data) => {
      onEnrolled(data.recoveryCodes);
      setCode("");
    },
  });
  const verify = trpc.staffAccess.verify.useMutation({
    onSuccess: () => {
      setCode("");
      onUnlocked();
    },
  });
  const logout = trpc.localAuth.logout.useMutation({
    onSuccess: () => window.location.reload(),
  });

  const error = beginSetup.error || confirmSetup.error || verify.error;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) return;
    if (state === "needs_setup") {
      confirmSetup.mutate({ code: trimmed });
    } else {
      verify.mutate({ code: trimmed });
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md rounded-2xl border bg-background p-6 shadow-sm space-y-5">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-emerald-600/10 text-emerald-700">
            <ShieldCheck className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-lg font-bold">الخطوة التانية للوحة الإدارة</h1>
            <p className="text-sm text-muted-foreground">{name || "حساب الفريق"}</p>
          </div>
        </div>

        {recoveryCodes ? (
          <div className="space-y-4">
            <p className="text-sm">
              تطبيق المصادقة اتفعل. احفظ أكواد الطوارئ دي في مكان آمن — كل كود بيشتغل مرة واحدة بس ومش هتظهر تاني:
            </p>
            <div dir="ltr" className="grid grid-cols-2 gap-2 rounded-xl border bg-muted/50 p-3 font-mono text-xs">
              {recoveryCodes.map((rc) => (
                <div key={rc} className="select-all text-center">
                  {rc}
                </div>
              ))}
            </div>
            <Button className="w-full" onClick={onUnlocked}>
              حفظت الأكواد، افتح اللوحة
            </Button>
          </div>
        ) : state === "needs_setup" ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              أول مرة تفتح اللوحة لازم تربط تطبيق مصادقة (زي Google Authenticator أو 1Password) بحسابك.
            </p>
            {!setup ? (
              <Button className="w-full" onClick={() => beginSetup.mutate()} disabled={beginSetup.isPending}>
                {beginSetup.isPending ? "بيجهّز المفتاح…" : "ابدأ إعداد تطبيق المصادقة"}
              </Button>
            ) : (
              <>
                <div className="space-y-2 rounded-xl border bg-muted/40 p-3 text-sm">
                  <div className="text-xs text-muted-foreground">المفتاح اليدوي (Base32):</div>
                  <div dir="ltr" className="select-all break-all font-mono text-sm font-semibold">
                    {setup.secret}
                  </div>
                  <div className="text-xs text-muted-foreground">أو افتح الرابط في تطبيق المصادقة:</div>
                  <a dir="ltr" href={setup.otpauthUri} className="block truncate font-mono text-xs underline">
                    {setup.otpauthUri}
                  </a>
                </div>
                <form className="space-y-3" onSubmit={submit}>
                  <div className="space-y-1.5">
                    <Label htmlFor="totp-setup-code">الكود (6 أرقام)</Label>
                    <Input
                      id="totp-setup-code"
                      dir="ltr"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder="123456"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                    />
                  </div>
                  {error && <p className="text-sm text-destructive">{error.message}</p>}
                  <Button type="submit" className="w-full" disabled={confirmSetup.isPending}>
                    {confirmSetup.isPending ? "بيأكد…" : "أكّد وفعّل الخطوة التانية"}
                  </Button>
                </form>
              </>
            )}
          </div>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <p className="text-sm text-muted-foreground">
              اكتب الكود اللي ظاهر دلوقتي في تطبيق المصادقة (أو كود طوارئ).
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="totp-code">الكود</Label>
              <Input
                id="totp-code"
                dir="ltr"
                autoComplete="one-time-code"
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            {error && <p className="text-sm text-destructive">{error.message}</p>}
            <Button type="submit" className="w-full" disabled={verify.isPending}>
              {verify.isPending ? "بيتحقق…" : "افتح لوحة الإدارة"}
            </Button>
          </form>
        )}

        <Button variant="ghost" className="w-full" onClick={() => logout.mutate()} disabled={logout.isPending}>
          اخرج بحساب تاني
        </Button>
      </div>
    </main>
  );
}
