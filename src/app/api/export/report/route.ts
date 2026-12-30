import { ZodError } from "zod";
import { db } from "@/db";
import { auth } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { REPORT_KEYS, reportCsv, type ReportKey } from "@/server/services/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/export/report?org=<id>&report=<key>&from=YYYY-MM-DD&to=YYYY-MM-DD&project=<id> — any workspace member. */
export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Sign in first", { status: 401 });
  const p = new URL(req.url).searchParams;
  const org = p.get("org") ?? "";
  const report = p.get("report") ?? "";
  if (!UUID.test(org) || !(REPORT_KEYS as readonly string[]).includes(report)) return new Response("Not found", { status: 404 });
  try {
    const { csv, filename } = await reportCsv(db, session.user.id, org, {
      report: report as ReportKey,
      from: p.get("from") || null,
      to: p.get("to") || null,
      projectId: p.get("project") || null,
    });
    // BOM so Excel opens UTF-8 names correctly.
    return new Response(`\uFEFF${csv}`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ZodError) return new Response("Invalid filters", { status: 400 });
    if (err instanceof AppError) return new Response(err.message, { status: err.code === "VALIDATION" ? 400 : err.code === "NOT_FOUND" ? 404 : 403 });
    throw err;
  }
}
