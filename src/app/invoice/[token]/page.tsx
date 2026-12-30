import { notFound } from "next/navigation";
import { db } from "@/db";
import { getPublicInvoice } from "@/server/services/invoicing";
import { Logo } from "@/components/ui/card";
import { InvoiceDocument } from "@/components/invoicing/invoice-document";
import { PrintButton } from "@/components/invoicing/print-button";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await getPublicInvoice(db, token);
  return {
    title: inv ? `${inv.label} · ${inv.workspaceName}` : "Invoice",
    robots: { index: false, follow: false },
    referrer: "no-referrer" as const,
  };
}

export default async function PublicInvoicePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await getPublicInvoice(db, token);
  if (!inv) notFound();
  return (
    <main className="min-h-screen bg-canvas px-4 py-10 print:bg-white print:p-0">
      <style>{`@media print { @page { margin: 16mm; } body { background: #fff !important; } }`}</style>
      <div className="mx-auto max-w-4xl">
        <div className="mb-5 flex items-center justify-between print:hidden">
          <span className="text-[15px] text-muted">
            {inv.status === "void" ? "This invoice was voided and is no longer payable." : inv.status === "paid" ? "Paid — thank you!" : `Invoice from ${inv.workspaceName}`}
          </span>
          <PrintButton />
        </div>
        <InvoiceDocument inv={inv} />
        <p className="mt-8 flex items-center justify-center gap-2 text-[13px] text-subtle print:hidden">
          Sent with <Logo className="text-[13px] [&_svg]:h-5 [&_svg]:w-5" />
        </p>
      </div>
    </main>
  );
}
