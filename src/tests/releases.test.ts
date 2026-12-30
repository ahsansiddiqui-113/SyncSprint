import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { boardColumns, tasks } from "@/db/schema";
import type { DB } from "@/db";
import { createTask } from "@/server/services/tasks";
import {
  createRelease, deleteRelease, generateNotes, generateReleaseNotes, getRelease, listReleases, publicChangelog, releaseCandidates,
  setChangelogEnabled, setPublished, setReleaseTask, setReleased, updateRelease,
} from "@/server/services/releases";
import { createProject } from "@/server/services/workspace";
import { makeTenant, testDb } from "./helpers";

let db: DB;
let a: Awaited<ReturnType<typeof makeTenant>>;
let b: Awaited<ReturnType<typeof makeTenant>>;

beforeAll(async () => {
  db = await testDb();
  a = await makeTenant("RelA");
  b = await makeTenant("RelB");
});

const newTask = async (t: typeof a, title: string, type: "epic" | "story" | "task" | "bug", done: boolean) => {
  const task = await createTask(db, t.member.id, { organizationId: t.org.id, columnId: t.columns[0]!.id, title, type });
  if (done) await db.update(tasks).set({ columnId: t.columns[t.columns.length - 1]!.id }).where(eq(tasks.id, task.id));
  return task;
};

describe("release notes", () => {
  it("groups done tasks by work item type and skips unfinished ones", () => {
    const notes = generateNotes({
      name: "v1",
      tasks: [
        { ref: "ENG-1", title: "Dark mode", type: "story", done: true },
        { ref: "ENG-2", title: "Faster search", type: "task", done: true },
        { ref: "ENG-3", title: "Crash on save", type: "bug", done: true },
        { ref: "ENG-4", title: "Billing epic", type: "epic", done: true },
        { ref: "ENG-5", title: "Not yet", type: "bug", done: false },
      ],
    });
    expect(notes).toBe("## New\n- ENG-1 Dark mode\n- ENG-4 Billing epic\n\n## Improvements\n- ENG-2 Faster search\n\n## Fixes\n- ENG-3 Crash on save");
    expect(generateNotes({ name: "v0", tasks: [] })).toMatch(/No finished work/);
  });
});

describe("releases", () => {
  it("tracks progress, links only same-project tasks and generates notes", async () => {
    const r = await createRelease(db, a.member.id, a.org.id, { projectId: a.project.id, name: "v1.0", targetDate: "2027-01-15" });
    await expect(createRelease(db, a.member.id, a.org.id, { projectId: a.project.id, name: "V1.0" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(createRelease(db, a.viewer.id, a.org.id, { projectId: a.project.id, name: "v9" })).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_MEMBER" });

    const s = await newTask(a, "Dark mode", "story", true);
    const f = await newTask(a, "Crash on save", "bug", true);
    const open = await newTask(a, "Half done", "task", false);
    for (const t of [s, f, open]) await setReleaseTask(db, a.member.id, a.org.id, r.id, t.id, true);

    // Another tenant's task looks like a missing one; another project's task is refused.
    await expect(setReleaseTask(db, a.member.id, a.org.id, r.id, b.task.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const other = await createProject(db, a.owner.id, { organizationId: a.org.id, name: "Other", key: "OTH" });
    const [otherCol] = await db.select().from(boardColumns).where(eq(boardColumns.projectId, other.id));
    const otherTask = await createTask(db, a.member.id, { organizationId: a.org.id, columnId: otherCol!.id, title: "Elsewhere" });
    await expect(setReleaseTask(db, a.member.id, a.org.id, r.id, otherTask.id, true)).rejects.toMatchObject({ code: "VALIDATION" });

    const detail = await getRelease(db, a.viewer.id, a.org.id, r.id);
    expect(detail.total).toBe(3);
    expect(detail.done).toBe(2);
    expect(detail.unfinished).toBe(1);
    const listed = (await listReleases(db, a.viewer.id, a.org.id, a.project.id)).find((x) => x.id === r.id)!;
    expect(listed.progress).toBeCloseTo(2 / 3);

    const cands = await releaseCandidates(db, a.member.id, a.org.id, r.id);
    expect(cands.map((c) => c.id)).not.toContain(s.id);
    expect(cands.map((c) => c.id)).toContain(a.task.id);
    expect(cands.map((c) => c.id)).not.toContain(otherTask.id);

    const notes = await generateReleaseNotes(db, a.member.id, a.org.id, r.id);
    expect(notes).toContain(`## New\n- ENG-${s.taskNumber} Dark mode`);
    expect(notes).toContain(`## Fixes\n- ENG-${f.taskNumber} Crash on save`);
    expect(notes).not.toContain("Half done");

    await setReleaseTask(db, a.member.id, a.org.id, r.id, open.id, false);
    expect((await getRelease(db, a.member.id, a.org.id, r.id)).total).toBe(2);
  });

  it("keeps the public changelog hidden until enabled, and shows only published released versions", async () => {
    const shipped = await createRelease(db, a.member.id, a.org.id, { projectId: a.project.id, name: "v2.0" });
    const planned = await createRelease(db, a.member.id, a.org.id, { projectId: a.project.id, name: "v3.0" });
    const quiet = await createRelease(db, a.member.id, a.org.id, { projectId: a.project.id, name: "v2.1" });

    await expect(publicChangelog(db, a.org.slug)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setChangelogEnabled(db, a.member.id, a.org.id, true)).rejects.toMatchObject({ code: "FORBIDDEN_REQUIRES_ADMIN" });
    await setChangelogEnabled(db, a.admin.id, a.org.id, true);

    await expect(setPublished(db, a.member.id, a.org.id, planned.id, true)).rejects.toMatchObject({ code: "VALIDATION" });
    const t = await newTask(a, "Exports", "story", true);
    await setReleaseTask(db, a.member.id, a.org.id, shipped.id, t.id, true);
    const res = await setReleased(db, a.member.id, a.org.id, shipped.id);
    expect(res.unfinished).toBe(0);
    expect(res.release.notes).toContain("Exports"); // empty notes are filled in on release
    await updateRelease(db, a.member.id, a.org.id, shipped.id, { notes: "## New\n- Exports to CSV" });
    await setPublished(db, a.member.id, a.org.id, shipped.id, true);
    await setReleased(db, a.member.id, a.org.id, quiet.id); // released but not published

    const pub = await publicChangelog(db, a.org.slug);
    expect(pub.releases.map((r) => r.name)).toEqual(["v2.0"]);
    expect(pub.releases[0]!.notes).toBe("## New\n- Exports to CSV");

    // Other workspaces' changelogs are independent.
    await expect(publicChangelog(db, b.org.slug)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Reopening unpublishes.
    await setReleased(db, a.member.id, a.org.id, shipped.id, false);
    expect((await publicChangelog(db, a.org.slug)).releases).toEqual([]);

    await setChangelogEnabled(db, a.admin.id, a.org.id, false);
    await expect(publicChangelog(db, a.org.slug)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("isolates tenants", async () => {
    const r = await createRelease(db, a.member.id, a.org.id, { projectId: a.project.id, name: "v-iso" });
    await expect(getRelease(db, b.owner.id, a.org.id, r.id)).rejects.toMatchObject({ code: "FORBIDDEN_NOT_A_MEMBER" });
    await expect(getRelease(db, b.owner.id, b.org.id, r.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updateRelease(db, b.owner.id, b.org.id, r.id, { name: "hacked" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteRelease(db, b.owner.id, b.org.id, r.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createRelease(db, b.owner.id, b.org.id, { projectId: a.project.id, name: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listReleases(db, b.owner.id, b.org.id)).map((x) => x.id)).not.toContain(r.id);
    await deleteRelease(db, a.member.id, a.org.id, r.id);
  });
});
