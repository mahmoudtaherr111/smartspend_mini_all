import { useState, type FormEvent } from "react";
import { Loader2, LockKeyhole, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@admin/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/components/ui/card";
import { Input } from "@admin/components/ui/input";
import { Label } from "@admin/components/ui/label";

interface AdminLoginProps {
  onLogin: (phone: string, password: string) => Promise<unknown>;
  isPending: boolean;
}

export function AdminLogin({ onLogin, isPending }: AdminLoginProps) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!phone.trim() || !password) {
      setErrorMessage("أدخل رقم التليفون وكلمة المرور.");
      return;
    }
    try {
      await onLogin(phone.trim(), password);
      toast.success("تم تسجيل الدخول إلى لوحة الإدارة");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "فشل تسجيل الدخول. راجع البيانات.";
      setErrorMessage(msg);
      toast.error(msg);
    }
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-indigo-50/50 dark:from-slate-950 dark:to-indigo-950/20 p-4"
      dir="rtl"
    >
      <Card className="w-full max-w-md border-slate-200/80 dark:border-slate-800 shadow-xl">
        <CardHeader className="space-y-3 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-md">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <CardTitle className="text-2xl font-black">لوحة التحكم الإدارية</CardTitle>
          <CardDescription>
            سجّل الدخول بحساب الإدارة العليا للمتابعة
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="admin-phone">رقم التليفون</Label>
              <Input
                id="admin-phone"
                name="phone"
                type="tel"
                dir="ltr"
                autoComplete="username"
                placeholder="01000000000"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                disabled={isPending}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="admin-password">كلمة المرور</Label>
              <Input
                id="admin-password"
                name="password"
                type="password"
                dir="ltr"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={isPending}
              />
            </div>

            {errorMessage && (
              <p
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"
              >
                {errorMessage}
              </p>
            )}

            <Button
              type="submit"
              disabled={isPending}
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold gap-2"
            >
              {isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  جاري التحقق...
                </>
              ) : (
                <>
                  <LockKeyhole className="h-4 w-4" />
                  تسجيل الدخول
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
