import { useState } from "react";
import { refreshLedgerViews } from "@/lib/ledger-refresh";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AdaptiveDialog,
  AdaptiveDialogContent,
  AdaptiveDialogDescription,
  AdaptiveDialogFooter,
  AdaptiveDialogHeader,
  AdaptiveDialogTitle,
} from "@/components/ui/adaptive-dialog";
import { ExpenseInputLimits } from "@contracts/constants";
import { financialBucket, financialMovement, movementOf } from "@contracts/ledger-movement";
import { movementKindForPurpose } from "@contracts/taxonomy";
import {
  defaultPurposeSub,
  defaultSubCategory,
  getCategoryOptionsForType,
  getPurposeOptionsForType,
  getSubCategoryOptions,
  purposeOptionValue,
  selectedPurposeOption,
} from "@/lib/financial-taxonomy";

export interface EditableExpense {
  bundle?: { feeAmount: string } | null;
  movementKind: string | null | undefined;
  movement: string | null | undefined;
  parsedMetadata?: unknown;
  id: number;
  amount: string | number;
  type: string;
  category: string;
  subCategory: string | null;
  reportPurposeCategoryId?: string | null;
  purposeSubId?: string | null;
  description: string | null;
  date: string | Date;
}

const TYPE_OPTIONS = [
  { value: "expense", label: "مصروف" },
  { value: "refund", label: "مرتجع" },
  { value: "income", label: "دخل" },
  { value: "transfer", label: "تحويل" },
  { value: "investment", label: "استثمار" },
] as const;
/** What the dialog offers: the four kinds, and a refund (an expense whose money came back). */
type ExpenseType = (typeof TYPE_OPTIONS)[number]["value"];

/** A refund is stored as a negative expense (ledgerAmount on the server). */
function kindOf(expense: EditableExpense): ExpenseType {
  if (expense.type === "expense" && Number(expense.amount) < 0) return "refund";
  const movement = financialMovement(expense);
  if (movement && ["personal_transfer", "loan", "gam3eya", "cash_transfer", "own_transfer", "card_payment"].includes(movement.kind)) return "transfer";
  return (financialBucket(expense) as ExpenseType) || "expense";
}

/** The day of an instant on this device, as the date input shows it (YYYY-MM-DD). */
function dayOf(value: string | Date): string {
  return new Date(value).toLocaleDateString("en-CA");
}

/**
 * Edits a saved item: amount, kind, category, date and description. A changed category
 * is also a lesson: `expense.update` records it as the user's correction, so the same
 * sentence is filed their way next time. Mount it only while open, so each opening starts
 * from the saved values.
 */
export function EditExpenseDialog({
  expense,
  open,
  onOpenChange,
  onSaved,
}: {
  expense: EditableExpense;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const utils = trpc.useUtils();
  const originalKind = kindOf(expense);
  const originalAmount = Math.abs(Number(expense.amount));
  const originalCategory = expense.reportPurposeCategoryId ? purposeOptionValue(expense.reportPurposeCategoryId) : expense.category;
  const originalSubCategory = expense.reportPurposeCategoryId && expense.purposeSubId ? expense.purposeSubId : expense.subCategory || "عام";
  const originalFlow = movementOf(expense);
  const originalDirection = originalFlow === "in" ? "incoming" : originalFlow === "out" ? "outgoing" : "";
  const [amount, setAmount] = useState(String(originalAmount));
  const [fee, setFee] = useState(String(Number(expense.bundle?.feeAmount ?? 0)));
  const [type, setType] = useState<ExpenseType>(originalKind);
  const [category, setCategory] = useState(originalCategory);
  const [subCategory, setSubCategory] = useState(originalSubCategory);
  const [direction, setDirection] = useState<"incoming" | "outgoing" | "">(originalDirection);
  const [day, setDay] = useState(dayOf(expense.date));
  const [description, setDescription] = useState(expense.description ?? "");
  const ledgerType = type === "refund" ? "expense" : type;
  const hasDirection = type === "transfer" || type === "investment";
  const purposeOptions = getPurposeOptionsForType(type);
  const purposeCategory = selectedPurposeOption(category);
  const categoryChanged = category !== originalCategory || subCategory !== originalSubCategory;

  const update = trpc.expense.update.useMutation({
    onSuccess: () => {
      toast.success("اتعدلت");
      refreshLedgerViews(utils);
      onSaved?.();
      onOpenChange(false);
    },
    onError: (error) => toast.error(error.message || "ماقدرناش نحفظ التعديل، جرّب تاني"),
  });

  const save = () => {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0 || value > ExpenseInputLimits.amountMax) {
      toast.error("اكتب مبلغ أكبر من صفر");
      return;
    }
    // Only what changed is sent, so an untouched date keeps its time of day.
    const changes: Parameters<typeof update.mutate>[0] = { id: expense.id };
    if (expense.bundle && Number(fee) !== Number(expense.bundle.feeAmount)) {
      if (!Number.isFinite(Number(fee)) || Number(fee) < 0 || Number(fee) > ExpenseInputLimits.amountMax) { toast.error("اكتب رسوم صحيحة أو صفر"); return; }
      changes.linkedFeeAmount = Number(fee);
    }
    if (value !== originalAmount) changes.amount = value;
    const purpose = purposeCategory && categoryChanged ? { category: purposeCategory.id, sub: subCategory } : undefined;
    const purposeMovementKind = purpose && movementKindForPurpose(purpose.category, purpose.sub);
    if (type !== originalKind) {
      changes.movementKind = purposeMovementKind ?? (type === "refund" ? "refund" : type === "transfer" ? "personal_transfer" : type === "investment" ? "investment" : type === "income" ? "income" : "spending");
      if (ledgerType !== expense.type) changes.type = ledgerType;
      changes.refund = type === "refund";
    }
    if (hasDirection && (direction !== originalDirection || type !== originalKind || purposeMovementKind)) {
      if (!direction) { toast.error("حدد الفلوس داخلة ولا خارجة"); return; }
      changes.direction = direction;
    }
    if (purpose) {
      changes.purpose = purpose;
      if (purposeMovementKind) changes.movementKind = purposeMovementKind;
    } else if (categoryChanged) {
      changes.category = category;
      changes.subCategory = subCategory;
    }
    if (day !== dayOf(expense.date)) changes.date = new Date(`${day}T12:00:00`).toISOString();
    if (description !== (expense.description ?? "")) changes.description = description.slice(0, ExpenseInputLimits.descriptionMax);
    if (Object.keys(changes).length === 1) {
      onOpenChange(false);
      return;
    }
    update.mutate(changes);
  };

  const legacyCategories = getCategoryOptionsForType(ledgerType, purposeCategory ? null : category);

  return (
    <AdaptiveDialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent dir="rtl">
        <AdaptiveDialogHeader>
          <AdaptiveDialogTitle>تعديل العملية</AdaptiveDialogTitle>
          <AdaptiveDialogDescription>
            لو غيّرت الفئة، التطبيق هيفتكر اختيارك للجمل اللي شبهها.
          </AdaptiveDialogDescription>
        </AdaptiveDialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor={`edit-amount-${expense.id}`}>{expense.bundle ? "المبلغ قبل الرسوم" : "المبلغ"}</Label>
            <Input
              id={`edit-amount-${expense.id}`}
              type="number"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          {expense.bundle && <div className="space-y-1"><Label htmlFor={`edit-fee-${expense.id}`}>الرسوم</Label><Input id={`edit-fee-${expense.id}`} type="number" inputMode="decimal" min="0" step="0.01" value={fee} onChange={(event) => setFee(event.target.value)} /></div>}
          <div className="space-y-1">
            <Label htmlFor={`edit-type-${expense.id}`}>النوع</Label>
            <select
              id={`edit-type-${expense.id}`}
              value={type}
              onChange={(event) => {
                const nextType = event.target.value as ExpenseType;
                setType(nextType);
                const options = getPurposeOptionsForType(nextType);
                if (!purposeCategory || !options.some(option => option.id === purposeCategory.id)) {
                  setCategory(purposeOptionValue(options[0].id));
                  setSubCategory(defaultPurposeSub(options[0]).id);
                }
                if (nextType === "transfer" || nextType === "investment") setDirection("");
              }}
              className="h-10 w-full rounded-md border bg-background px-2 text-sm"
            >
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          {hasDirection && <div className="space-y-1">
            <Label htmlFor={`edit-direction-${expense.id}`}>حركة الفلوس</Label>
            <select id={`edit-direction-${expense.id}`} value={direction} onChange={event => {
              const next = event.target.value;
              if (next === "" || next === "incoming" || next === "outgoing") setDirection(next);
            }} className="h-10 w-full rounded-md border bg-background px-2 text-sm">
              <option value="">حدد الاتجاه</option>
              <option value="outgoing">فلوس خارجة</option>
              <option value="incoming">فلوس داخلة</option>
            </select>
          </div>}
          <div className="space-y-1">
            <Label htmlFor={`edit-category-${expense.id}`}>الفئة</Label>
            <select
              id={`edit-category-${expense.id}`}
              value={category}
              onChange={(event) => {
                const next = event.target.value;
                const purpose = selectedPurposeOption(next);
                setCategory(next);
                setSubCategory(purpose ? defaultPurposeSub(purpose).id : defaultSubCategory(next));
              }}
              className="h-10 w-full rounded-md border bg-background px-2 text-sm"
            >
              {purposeOptions.map(option => <option key={option.id} value={purposeOptionValue(option.id)}>{option.nameAr}</option>)}
              {legacyCategories.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`edit-sub-${expense.id}`}>الفئة الفرعية</Label>
            <select
              id={`edit-sub-${expense.id}`}
              value={subCategory}
              onChange={(event) => setSubCategory(event.target.value)}
              className="h-10 w-full rounded-md border bg-background px-2 text-sm"
            >
              {purposeCategory?.subs.map(sub => <option key={sub.id} value={sub.id}>{sub.nameAr}</option>)}
              {!purposeCategory && [...new Set([subCategory, ...getSubCategoryOptions(category)])].map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`edit-day-${expense.id}`}>التاريخ</Label>
            <Input
              id={`edit-day-${expense.id}`}
              type="date"
              value={day}
              onChange={(event) => setDay(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`edit-description-${expense.id}`}>الوصف</Label>
            <Input
              id={`edit-description-${expense.id}`}
              value={description}
              maxLength={ExpenseInputLimits.descriptionMax}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
        </div>
        <AdaptiveDialogFooter className="flex-row gap-2 sm:gap-0">
          <Button variant="outline" className="flex-1" onClick={() => onOpenChange(false)}>
            رجوع
          </Button>
          <Button className="flex-1" disabled={update.isPending} onClick={save}>
            {update.isPending ? "بنحفظ..." : "احفظ التعديل"}
          </Button>
        </AdaptiveDialogFooter>
      </AdaptiveDialogContent>
    </AdaptiveDialog>
  );
}
