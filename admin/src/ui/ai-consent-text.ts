/**
 * What a person agrees to before AI reads what they send (contracts/ai-consent.ts), for staff who try a sentence in the
 * console with their own account. The app shows the same words from app_ar.arb; `tests/ai-consent.test.ts` holds the two equal.
 */
export const aiConsentText = (companies: string[]) => [
  { title: "إيه اللي بيتبعت؟", body: "الجمل اللي بتكتبها، وتسجيلات صوتك، وصور الفواتير، وأسئلتك، والأرقام اللي محتاجها من عملياتك عشان يرد." },
  { title: "بيروح لمين؟", body: `${companies.join("، ")}. دي شركات ذكاء اصطناعي وسيرفراتها بره مصر. لو زادت عليهم شركة هنسألك تاني.` },
  { title: "ليه؟", body: "عشان يعرف المبلغ والنوع من كلامك، ويرد على أسئلتك عن فلوسك." },
  { title: "ولو مش عايز؟", body: "سجّل بإيدك من غيره. ولو وافقت، تقدر توقفه في أي وقت من «الإعدادات» ثم «البيانات والخصوصية»." },
];
