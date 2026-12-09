import { trpc } from "@admin/lib/trpc";
import { LoadError, Loading } from "../../ui/states";

/**
 * Senders the catalog does not know (decision 0069): people's accounts are made under these names until the sender
 * is added to a bank or wallet in «البنوك والمحافظ» (its sender ids). Sender ids only, never a message.
 */
export function UnknownSenders() {
  const list = trpc.captureAdmin.unknownSenders.useQuery();
  if (list.isLoading) return <Loading />;
  if (!list.data) return <LoadError message="ماقدرناش نجيب المرسلين." onRetry={() => list.refetch()} />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        رسايل جت من مرسلين مش في القايمة آخر 30 يوم. الناس بيتعملهم حساب باسم المرسل زي ما هو. ضيف المرسل لبنكه أو محفظته من «البنوك والمحافظ» عشان الحسابات الجديدة تتسمى صح.
      </p>
      {list.data.length === 0 ? (
        <p className="text-sm">مفيش مرسلين جداد.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-right">
              <tr>
                <th scope="col" className="p-2">المرسل</th>
                <th scope="col" className="p-2">رسايل</th>
                <th scope="col" className="p-2">أشخاص</th>
                <th scope="col" className="p-2">آخر مرة</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((row) => (
                <tr key={row.sender} className="border-t">
                  <td className="p-2 font-medium" dir="ltr">{row.sender}</td>
                  <td className="p-2">{row.messages}</td>
                  <td className="p-2">{row.people}</td>
                  <td className="p-2">{new Date(row.lastSeen).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
