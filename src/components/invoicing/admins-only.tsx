import { Lock } from "lucide-react";
import { Card } from "@/components/ui/card";

export function AdminsOnly({ what }: { what: string }) {
  return (
    <Card className="flex flex-col items-center gap-2 p-12 text-center">
      <Lock className="h-8 w-8 text-subtle" />
      <p className="text-[16px] font-medium">Only workspace admins can see {what}</p>
      <p className="max-w-md text-[15px] text-subtle">Ask an admin if you need access. Your own hours are on the Timesheets page.</p>
    </Card>
  );
}
