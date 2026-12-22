import { useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import {
  Activity,
  Banknote,
  BookOpen,
  Brain,
  Building2,
  ChartLine,
  Cpu,
  Home,
  Layers,
  Megaphone,
  LifeBuoy,
  SlidersHorizontal,
  LogOut,
  Menu,
  Plug,
  Receipt,
  Settings2,
  ScrollText,
  Users,
  X,
} from "lucide-react";
import { Button } from "@admin/kit/button";
import { trpc } from "@admin/lib/trpc";
import { AlertsBell } from "./AlertsBell";

interface Area {
  to: string;
  label: string;
  hint: string;
  icon: typeof Home;
  adminOnly?: boolean;
}

interface Group {
  /** Empty for the first group, which needs no heading. */
  title: string;
  areas: Area[];
}

// The console in seven groups, named by the work an admin does. Every page keeps its address; a group only gathers
// the pages that answer the same question, so the list stays short.
const GROUPS: Group[] = [
  {
    title: "",
    areas: [
      { to: "/", label: "النهارده", hint: "الأرقام المهمة واللي مستنيك", icon: Home, adminOnly: true },
    ],
  },
  {
    title: "الناس",
    areas: [
      { to: "/people", label: "الحسابات", hint: "كل حساب: سجّل إيه، واستهلك قد إيه", icon: Users, adminOnly: true },
      { to: "/support", label: "الدعم", hint: "اللي مستنيين رد", icon: LifeBuoy },
    ],
  },
  {
    title: "التسجيلات",
    areas: [
      { to: "/ai/classifications", label: "الجمل", hint: "كل جملة: اتفهمت إزاي، وأخدت كام توكن وبكام، وجودة الفهم", icon: Brain, adminOnly: true },
      { to: "/bank-messages", label: "رسايل البنوك", hint: "جرّب رسالة، والأرقام، والبنوك، والإعدادات", icon: Building2, adminOnly: true },
      { to: "/ai/rules", label: "القاموس والأسئلة", hint: "اللي التطبيق اتعلمه واللي مستني إجابة", icon: BookOpen, adminOnly: true },
    ],
  },
  {
    title: "الذكاء والتكلفة",
    areas: [
      { to: "/ai/calls", label: "النداءات", hint: "كل نداء للذكاء: مين، ليه، أنهي موديل، بكام", icon: Receipt, adminOnly: true },
      { to: "/ai/setup", label: "الموديلات", hint: "موديل كل وظيفة والاحتياطي", icon: Cpu, adminOnly: true },
      { to: "/ai/connectors", label: "الموصلات والمفاتيح", hint: "خدمات الذكاء ومفاتيحها وأسعارها", icon: Plug, adminOnly: true },
    ],
  },
  {
    title: "الفلوس والباقات",
    areas: [
      { to: "/money", label: "الفلوس", hint: "الاشتراكات والإيراد", icon: Banknote, adminOnly: true },
      { to: "/plans", label: "الباقات والحدود", hint: "كل باقة بتعمل إيه وقد إيه، والمكالمة", icon: Layers, adminOnly: true },
    ],
  },
  {
    title: "النمو والتواصل",
    areas: [
      { to: "/growth", label: "النمو", hint: "بيسجلوا وبيرجعوا؟ ومن أنهي موبايل", icon: ChartLine, adminOnly: true },
      { to: "/communications", label: "التواصل والإعلانات", hint: "الإشعارات وواتساب والإعلانات", icon: Megaphone, adminOnly: true },
    ],
  },
  {
    title: "النظام",
    areas: [
      { to: "/operations", label: "التشغيل", hint: "إيقاف الميزات، السقف، التحديثات", icon: SlidersHorizontal, adminOnly: true },
      { to: "/status", label: "حالة السيرفر", hint: "قاعدة البيانات والمهام والخدمات", icon: Activity, adminOnly: true },
      { to: "/audit", label: "سجل الأدمن", hint: "مين غيّر إيه وإمتى", icon: ScrollText, adminOnly: true },
      { to: "/settings", label: "كل الإعدادات", hint: "أي إعداد في السيرفر، مباشرةً", icon: Settings2, adminOnly: true },
    ],
  },
];

export function Shell({
  name,
  isAdmin,
  children,
}: {
  name: string;
  isAdmin: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const signOut = trpc.localAuth.logout.useMutation({
    onSettled: () => window.location.assign("/admin/"),
  });
  const groups = GROUPS.map((group) => ({ ...group, areas: group.areas.filter((area) => isAdmin || !area.adminOnly) }))
    .filter((group) => group.areas.length > 0);

  // A label per page with its hint on hover, under its group's heading: seven short groups instead of one long list.
  const nav = (
    <nav className="flex flex-col gap-3" aria-label="أقسام الإدارة">
      {groups.map((group) => (
        <div key={group.title || "start"} className="flex flex-col gap-0.5">
          {group.title && (
            <span className="px-3 pb-0.5 text-xs font-semibold text-muted-foreground">{group.title}</span>
          )}
          {group.areas.map((area) => (
            <NavLink
              key={area.to}
              to={area.to}
              end={area.to === "/"}
              title={area.hint}
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
                  isActive
                    ? "bg-emerald-600/10 font-semibold text-emerald-800 dark:text-emerald-300"
                    : "hover:bg-muted"
                }`
              }
            >
              <area.icon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{area.label}</span>
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-muted/30">
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background px-4">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          aria-label={open ? "اقفل القايمة" : "افتح القايمة"}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </Button>
        <span className="font-bold">إدارة SmartSpend</span>
        <span className="flex-1" />
        <span className="hidden text-sm text-muted-foreground sm:inline">
          {name}
        </span>
        {isAdmin && <AlertsBell />}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => signOut.mutate()}
          disabled={signOut.isPending}
        >
          <LogOut className="size-4" aria-hidden />
          خروج
        </Button>
      </header>
      <div className="mx-auto flex max-w-[1500px] gap-6 px-4 py-6">
        <aside className="hidden w-60 shrink-0 lg:block">
          <div className="sticky top-20">{nav}</div>
        </aside>
        {open && (
          <div
            className="fixed inset-x-0 top-14 z-20 border-b bg-background p-4 shadow-sm lg:hidden"
          >
            {nav}
          </div>
        )}
        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
