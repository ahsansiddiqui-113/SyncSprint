"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, LifeBuoy, Loader2 } from "lucide-react";
import { submitPortalRequestAction } from "@/actions/desk.actions";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";

export function PortalForm({ token, portal }: { token: string; portal: { name: string; intro: string | null; workspace: string } }) {
  const [sent, setSent] = useState<{ ref: string | null; followUrl: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (sent) {
    return (
      <Card className="p-10 text-center">
        <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-600" />
        <h1 className="mt-4 text-2xl font-bold tracking-tight">Thanks, we got it</h1>
        <p className="mt-2 text-[15px] text-muted">
          {sent.ref ? <>Your request is <strong>{sent.ref}</strong>. </> : null}
          We&apos;ve emailed you a private link to follow it and reply.
        </p>
        {sent.followUrl && (
          <Link href={sent.followUrl} className="mt-6 inline-flex h-11 items-center rounded-lg bg-primary px-5 text-[15px] font-medium text-white hover:bg-primary-dark">
            View your request
          </Link>
        )}
        <div>
          <button className="mt-4 cursor-pointer text-[14px] font-medium text-primary hover:underline" onClick={() => setSent(null)}>Send another request</button>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-8">
      <div className="flex items-center gap-2 text-[13px] font-medium text-subtle">
        <LifeBuoy className="h-4 w-4 text-primary" /> {portal.workspace}
      </div>
      <h1 className="mt-1 text-2xl font-bold tracking-tight">{portal.name}</h1>
      {portal.intro && <p className="mt-2 whitespace-pre-wrap text-[15px] text-muted">{portal.intro}</p>}
      <form
        className="mt-6 space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const get = (k: string) => String(fd.get(k) ?? "");
          setPending(true);
          setError(null);
          const r = await submitPortalRequestAction(
            token,
            { name: get("name"), email: get("email"), subject: get("subject"), body: get("body"), priority: (get("priority") || undefined) as "low" | "medium" | "high" | "urgent" | undefined },
            get("website"),
          );
          setPending(false);
          if (!r.ok) return setError(r.message);
          setSent({ ref: r.ref, followUrl: r.followUrl });
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="hp-name">Your name <span className="text-rose-600">*</span></Label><Input id="hp-name" name="name" required maxLength={120} autoComplete="name" /></div>
          <div className="space-y-1.5"><Label htmlFor="hp-email">Email <span className="text-rose-600">*</span></Label><Input id="hp-email" name="email" type="email" required maxLength={255} autoComplete="email" /></div>
        </div>
        <div className="space-y-1.5"><Label htmlFor="hp-subject">Summary <span className="text-rose-600">*</span></Label><Input id="hp-subject" name="subject" required maxLength={200} placeholder="e.g. Can't sign in to the VPN" /></div>
        <div className="space-y-1.5">
          <Label htmlFor="hp-body">Details <span className="text-rose-600">*</span></Label>
          <Textarea id="hp-body" name="body" required rows={6} maxLength={10_000} placeholder="What happened, what you expected, and anything you've tried." />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="hp-priority">How urgent is it?</Label>
          <Select id="hp-priority" name="priority" defaultValue="medium">
            <option value="low">Low: whenever you can</option>
            <option value="medium">Normal</option>
            <option value="high">High: it&apos;s blocking my work</option>
            <option value="urgent">Urgent: something is down</option>
          </Select>
        </div>
        {/* Honeypot: hidden from people, irresistible to bots. */}
        <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
          <label htmlFor="website">Website</label>
          <input id="website" name="website" tabIndex={-1} autoComplete="off" />
        </div>
        {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-[14px] text-rose-800">{error}</p>}
        <Button size="lg" className="w-full" disabled={pending}>{pending && <Loader2 className="h-4 w-4 animate-spin" />} Send request</Button>
      </form>
    </Card>
  );
}
