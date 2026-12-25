/** Versions of the mobile apps as the console's "oldest version allowed" takes them: three numbers, x.y.z. */
export const APP_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** The settings that hold the oldest version each platform's app may be, by platform. */
export const MIN_VERSION_SETTINGS = {
  android: "mobile_min_version_android",
  ios: "mobile_min_version_ios",
} as const;

/** Negative when `a` comes before `b`, part by part: 1.9.0 before 1.10.0. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] || 0) - (right[i] || 0);
    if (difference) return difference;
  }
  return 0;
}
