/**
 * Payday and income have a home in the app: the profile (`user_profiles.financial_info`, filled by
 * `profile.submitOnboardingAnswer`), and the profile is what decides the finance periods. A memory that said the same
 * thing was a second copy that could disagree with it, so a memory in one of these slots is written to the profile and
 * not kept as a memory (decision 0071). `housing.rent` has no profile field yet; it stays a memory until one exists, and
 * adding the route here is the whole change.
 *
 * Two cases the write path and the nightly pass share:
 *  - the sentence has no clear single number: nothing is routed, the memory is kept as it was said;
 *  - the profile already holds a value for it (`compareWithProfile`): the newer statement wins, by the time the user said
 *    it; when the profile cannot say when, it is reported as a conflict and neither side is changed.
 */
import { arabicIndicToAscii, parseArabicNumbers } from "../../lib/arabic-number-parser";
import { PROFILE_FIELDS, type ProfileFieldKey } from "../../../contracts/profile-fields";
import { applyOnboardingAnswer } from "../adaptive-question-engine";
import {
  getSmartProfile,
  saveSmartProfile,
  type SmartUserProfile,
} from "../user-profile-service";
import type { MemoryOwner } from "./slot-store";

export interface ProfileRoute {
  /** The profile question whose answer this is (contracts/profile-fields.ts). */
  key: ProfileFieldKey;
  /** The value the sentence states, or null when it does not state exactly one. */
  parse(content: string): number | null;
}

/** Every number in a sentence, spoken or written, Arabic-Indic digits and number words included. */
export function numbersIn(content: string): number[] {
  const text = parseArabicNumbers(arabicIndicToAscii(content)).replace(/(\d),(\d{3})/g, "$1$2");
  return [...text.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0])).filter(Number.isFinite);
}

/** The one distinct number of a sentence that falls in the range; null when there is none or there are several. */
function onlyNumberIn(content: string, min: number, max: number): number | null {
  const inRange = [...new Set(numbersIn(content).filter((value) => value >= min && value <= max))];
  return inRange.length === 1 ? inRange[0] : null;
}

function fieldRange(key: ProfileFieldKey): { min: number; max: number } {
  const field = PROFILE_FIELDS.find((item) => item.key === key);
  return { min: field?.min ?? 1, max: field?.max ?? 10_000_000 };
}

export const PROFILE_ROUTES: Readonly<Record<string, ProfileRoute>> = {
  "income.payday": {
    key: "salary_day",
    parse: (content) => {
      const { min, max } = fieldRange("salary_day");
      const day = onlyNumberIn(content, min, max);
      return day !== null && Number.isInteger(day) ? day : null;
    },
  },
  "income.monthly": {
    key: "income_level",
    parse: (content) => {
      const { min, max } = fieldRange("income_level");
      // A day of the month in the same sentence ("مرتبه 15 ألف ويقبض يوم 27") is not the amount.
      const amounts = [...new Set(numbersIn(content).filter((value) => value >= Math.max(min, 100) && value <= max))];
      return amounts.length === 1 ? Math.round(amounts[0]) : null;
    },
  },
};

export function profileRouteOf(slot: string | null | undefined): ProfileRoute | null {
  return slot ? (PROFILE_ROUTES[slot] ?? null) : null;
}

/** A value the sentence states for a routed slot, or null when it is not routed or not clear. */
export function routedValue(slot: string | null | undefined, content: string): { route: ProfileRoute; value: number } | null {
  const route = profileRouteOf(slot);
  if (!route) return null;
  const value = route.parse(content);
  return value === null ? null : { route, value };
}

export type ProfileComparison =
  | "empty" // the profile has no value: the statement fills it
  | "same" // the profile already says it
  | "memory_newer" // the profile differs and the statement is the newer
  | "profile_newer" // the profile differs and its answer is the newer
  | "unknown"; // the profile differs and cannot say when

function currentOf(profile: SmartUserProfile, key: ProfileFieldKey): unknown {
  const field = PROFILE_FIELDS.find((item) => item.key === key);
  if (!field) return undefined;
  const section = field.section === "basicInfo" ? profile.basicInfo : profile.financialInfo;
  return section[field.path];
}

export function compareWithProfile(
  profile: SmartUserProfile,
  route: ProfileRoute,
  value: number,
  observedAt: Date,
): ProfileComparison {
  const current = currentOf(profile, route.key);
  const number = Number(current);
  if (current === undefined || current === null || current === "" || !Number.isFinite(number) || number === 0) {
    // The payday answer "no fixed day" is stored as null with hasFixedSalary false: nothing to disagree with.
    return "empty";
  }
  if (number === value) return "same";
  const answered = profile.onboardingAnswers[route.key];
  const when = Date.parse(String(answered?.updatedAt ?? answered?.answeredAt ?? ""));
  if (!Number.isFinite(when)) return "unknown";
  return observedAt.getTime() >= when ? "memory_newer" : "profile_newer";
}

/** Writes the value through the profile's own rules (`applyOnboardingAnswer`, as the profile screen and a call do). */
export async function writeToProfile(
  owner: MemoryOwner,
  route: ProfileRoute,
  value: number,
  observedAt: Date,
  loaded?: SmartUserProfile,
): Promise<void> {
  const profile = loaded ?? (await getSmartProfile(owner.userId, owner.userType));
  const next = applyOnboardingAnswer(profile, route.key, value, false, observedAt);
  await saveSmartProfile(owner.userId, owner.userType, next);
}

export type RouteOutcome = "routed" | "kept" | "profile_wins";

/**
 * What the user just said about a routed slot (a live write): the profile takes it, unless the profile's own answer
 * is newer than what was said (a delayed write), in which case the older statement is dropped. A sentence that states
 * no clear number is not routed ("kept": the caller stores it as a memory).
 */
export async function routeStatement(
  owner: MemoryOwner,
  slot: string | null | undefined,
  content: string,
  observedAt: Date,
): Promise<RouteOutcome> {
  const parsed = routedValue(slot, content);
  if (!parsed) return "kept";
  const profile = await getSmartProfile(owner.userId, owner.userType);
  const comparison = compareWithProfile(profile, parsed.route, parsed.value, observedAt);
  if (comparison === "same" || comparison === "profile_newer") return "profile_wins";
  // "unknown": the user is saying it now, and the profile cannot say it is newer; what is said now is the newest.
  await writeToProfile(owner, parsed.route, parsed.value, observedAt, profile);
  return "routed";
}
