import { useState } from "react";
import { APP_VERSION, MIN_VERSION_SETTINGS } from "@contracts/app-version";
import { trpc } from "@admin/lib/trpc";
import { Confirm } from "./Confirm";

type Platform = keyof typeof MIN_VERSION_SETTINGS;
const NAMES: Record<Platform, string> = { android: "أندرويد", ios: "آيفون" };

function Impact({ platform, version }: { platform: Platform; version: string }) {
  const impact = trpc.adminConsole.minVersionImpact.useQuery({ platform, version });
  return (
    <p>
      <b>{NAMES[platform]} {version}:</b>{" "}
      {impact.data
        ? `ده هيوقف ${impact.data.stopped} من ${impact.data.total} موبايل استعملوا التطبيق آخر 7 أيام، لحد ما يحدّثوا.`
        : impact.isError
          ? "ماقدرناش نعد الموبايلات اللي هتقف."
          : "بنعد الموبايلات…"}
    </p>
  );
}

/**
 * Saving settings, with a question first when the oldest app version allowed changes: it stops phones on their next
 * open, so the admin sees how many. A value the server would refuse goes straight to it, which answers why.
 */
export function useVersionGuard(save: (changes: Record<string, string>) => void) {
  const [pending, setPending] = useState<Record<string, string> | null>(null);
  const asked = (changes: Record<string, string>) =>
    (Object.entries(MIN_VERSION_SETTINGS) as [Platform, string][]).filter(([, key]) => APP_VERSION.test(changes[key] ?? ""));
  return {
    submit: (changes: Record<string, string>) => (asked(changes).length ? setPending(changes) : save(changes)),
    dialog: (
      <Confirm open={!!pending} onOpenChange={(open) => !open && setPending(null)} title="تجبر الناس على التحديث؟" confirmLabel="احفظ" danger
        onConfirm={() => { if (pending) save(pending); setPending(null); }}>
        {pending && asked(pending).map(([platform, key]) => <Impact key={platform} platform={platform} version={pending[key]} />)}
      </Confirm>
    ),
  };
}
