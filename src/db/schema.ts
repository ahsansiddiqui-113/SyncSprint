import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  doublePrecision,
  timestamp,
  jsonb,
  date,
  pgEnum,
  index,
  uniqueIndex,
  primaryKey,
  check,
  customType,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const orgRoleEnum = pgEnum("org_role", ["owner", "admin", "member", "viewer", "guest"]);
export const taskPriorityEnum = pgEnum("task_priority", ["low", "medium", "high", "urgent"]);
export const inviteStatusEnum = pgEnum("invite_status", ["pending", "accepted", "revoked"]);
export const sprintStatusEnum = pgEnum("sprint_status", ["planned", "active", "completed"]);
export const customFieldTypeEnum = pgEnum("custom_field_type", ["text", "number", "select", "date", "person"]);
export const timeOffKindEnum = pgEnum("time_off_kind", ["vacation", "sick", "holiday", "other"]);
export const notificationKindEnum = pgEnum("notification_kind", ["mention", "assigned", "comment", "completed", "capacity", "automation", "reminder", "form", "dev"]);
export const keyResultKindEnum = pgEnum("key_result_kind", ["number", "tasks"]);
export const recurrenceFrequencyEnum = pgEnum("recurrence_frequency", ["daily", "weekdays", "weekly", "monthly"]);
export const apiKeyScopeEnum = pgEnum("api_key_scope", ["read", "write"]);
/** trial: 14-day free trial · payg: monthly per active user · team: yearly, up to 50 · business: yearly, 51-100 · comped: free, granted by the platform owner */
export const planEnum = pgEnum("plan", ["trial", "payg", "team", "business", "comped"]);
export const billingStatusEnum = pgEnum("billing_status", ["trialing", "active", "past_due", "canceled", "suspended"]);
/** Manual project status update (portfolio), like Asana / Jira status reports. */
export const projectStatusEnum = pgEnum("project_status", ["on_track", "at_risk", "off_track", "on_hold", "complete"]);
export const chatKindEnum = pgEnum("chat_kind", ["slack", "teams", "discord", "google_chat"]);
export const repoProviderEnum = pgEnum("repo_provider", ["github", "gitlab"]);
export const devLinkKindEnum = pgEnum("dev_link_kind", ["commit", "pull_request", "branch"]);
export const devLinkStateEnum = pgEnum("dev_link_state", ["open", "merged", "closed", "pushed"]);
export const digestEnum = pgEnum("digest_frequency", ["off", "daily", "weekly"]);
export const whiteboardKindEnum = pgEnum("whiteboard_kind", ["whiteboard", "mindmap"]);
export const whiteboardItemKindEnum = pgEnum("whiteboard_item_kind", ["note", "rect", "ellipse", "text", "arrow", "task", "node"]);

/** Postgres bytea for small attachments (kept in the database so serverless hosts need no extra storage). */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v)),
});
/** Work item types (Azure Boards / Jira style). Hierarchy uses parentId (one level). */
export const workItemTypeEnum = pgEnum("work_item_type", ["epic", "story", "task", "bug"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
};

/* -------------------------------------------------------------------------- */
/*                         Identity (shared with Better Auth)                  */
/* -------------------------------------------------------------------------- */

// 1. Users. Better Auth's `image` field is mapped to `avatarUrl` in src/lib/auth.ts.
export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    avatarUrl: text("avatar_url"),
    emailVerified: boolean("email_verified").default(false).notNull(),
    isDemo: boolean("is_demo").default(false).notNull(),
    twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("users_email_idx").on(t.email)]
);

// Better Auth: sessions, linked accounts (password hash / OAuth tokens), verification tokens.
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("sessions_token_idx").on(t.token), index("sessions_user_idx").on(t.userId)]
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("accounts_user_idx").on(t.userId)]
);

export const verifications = pgTable("verifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ...timestamps,
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/* -------------------------------------------------------------------------- */
/*                                   Tenancy                                  */
/* -------------------------------------------------------------------------- */

// 2. Organizations (tenants)
export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    slug: varchar("slug", { length: 80 }).notNull(),
    isDemo: boolean("is_demo").default(false).notNull(),
    // ---- billing (src/lib/billing-rules.ts turns these into an access level) ----
    plan: planEnum("plan").default("trial").notNull(),
    billingStatus: billingStatusEnum("billing_status").default("trialing").notNull(),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    /** Paid through this moment (from the payment provider). */
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").default(false).notNull(),
    /** When a failed payment's grace ends (full access until then). */
    graceEndsAt: timestamp("grace_ends_at", { withTimezone: true }),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    suspendedReason: varchar("suspended_reason", { length: 200 }),
    /** Seats paid for on the current subscription. */
    seatsPurchased: integer("seats_purchased"),
    /** First moment billable members exceeded the plan limit (7-day grace for new invites). */
    seatOverageSince: timestamp("seat_overage_since", { withTimezone: true }),
    polarCustomerId: varchar("polar_customer_id", { length: 80 }),
    polarSubscriptionId: varchar("polar_subscription_id", { length: 80 }),
    /** Customer admins can let the platform owner look in (read-only) until this time. */
    supportAccessUntil: timestamp("support_access_until", { withTimezone: true }),
    // ---- security (Phase 9) ----
    /** Everyone must have two-step sign-in turned on to open this workspace. */
    require2fa: boolean("require_2fa").default(false).notNull(),
    /** Members must sign in through the workspace's SSO provider (password and social sign-in refused). */
    ssoRequired: boolean("sso_required").default(false).notNull(),
    /** One IP or CIDR per line; empty = anywhere. Checked on every request. */
    ipAllowlist: text("ip_allowlist"),
    /** Audit entries older than this are purged (null = keep forever). Minimum 90. */
    auditRetentionDays: integer("audit_retention_days"),
    /** SCIM bearer token (sha-256), for automatic user provisioning from an identity provider. */
    scimTokenHash: varchar("scim_token_hash", { length: 64 }),
    onboardingDismissedAt: timestamp("onboarding_dismissed_at", { withTimezone: true }),
    // ---- business modules ----
    /** Race-free invoice numbering (UPDATE ... RETURNING), like projects.taskCounter. */
    invoiceCounter: integer("invoice_counter").default(0).notNull(),
    /** Currency for rates and invoices (ISO 4217). */
    currency: varchar("currency", { length: 3 }).default("USD").notNull(),
    /** Publish released versions at /changelog/<slug>. */
    changelogEnabled: boolean("changelog_enabled").default(false).notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("orgs_slug_idx").on(t.slug), index("orgs_polar_sub_idx").on(t.polarSubscriptionId)]
);

// 3. Memberships — the single source of truth for RBAC.
export const orgMembers = pgTable(
  "org_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: orgRoleEnum("role").default("member").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("org_member_unique_idx").on(t.organizationId, t.userId),
    index("org_members_user_idx").on(t.userId),
  ]
);

// 4. Invites (token links, role pre-assigned)
export const orgInvites = pgTable(
  "org_invites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 255 }).notNull(),
    role: orgRoleEnum("role").default("member").notNull(),
    token: varchar("token", { length: 128 }).notNull(),
    status: inviteStatusEnum("status").default("pending").notNull(),
    invitedById: uuid("invited_by_id").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("invites_token_idx").on(t.token),
    index("invites_org_idx").on(t.organizationId, t.status),
  ]
);

/* -------------------------------------------------------------------------- */
/*                               Workspace data                               */
/* -------------------------------------------------------------------------- */

// 5. Projects
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    key: varchar("key", { length: 10 }).notNull(), // e.g. "ENG"
    description: text("description"),
    // Monotonic counter used to mint ENG-1, ENG-2, ... race-free (UPDATE ... RETURNING).
    taskCounter: integer("task_counter").default(0).notNull(),
    /** Latest manual status update for the portfolio (null = not reported yet). */
    status: projectStatusEnum("status"),
    statusNote: varchar("status_note", { length: 500 }),
    statusUpdatedAt: timestamp("status_updated_at", { withTimezone: true }),
    statusUpdatedById: uuid("status_updated_by_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    /** Secret part of the project's email-to-task address (null = off). */
    inboundEmailToken: varchar("inbound_email_token", { length: 40 }),
    /** The client this project is for (CRM-lite); drives invoicing and client reports. */
    clientId: uuid("client_id").references((): AnyPgColumn => clients.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("project_inbound_token_idx").on(t.inboundEmailToken),
    uniqueIndex("project_org_key_idx").on(t.organizationId, t.key),
    index("projects_org_idx").on(t.organizationId),
  ]
);

// 6. Board columns
export const boardColumns = pgTable(
  "board_columns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 80 }).notNull(),
    position: doublePrecision("position").notNull(),
    /** Custom status color; null = default palette by position. */
    color: varchar("color", { length: 7 }),
    /** Work-in-progress limit (null = none). Exceeding it warns, never blocks. */
    wipLimit: integer("wip_limit"),
  },
  (t) => [index("columns_project_idx").on(t.organizationId, t.projectId)]
);

// 7. Tasks — fractional `position` + optimistic-lock `version`
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Subtasks: one level deep (a subtask cannot have subtasks), same project as the parent.
    parentId: uuid("parent_id").references((): AnyPgColumn => tasks.id, { onDelete: "cascade" }),
    type: workItemTypeEnum("type").default("task").notNull(),
    // Removing a sprint sends its tasks back to the backlog.
    sprintId: uuid("sprint_id").references((): AnyPgColumn => sprints.id, { onDelete: "set null" }),
    /** Assigned to a group (QA, Devs...): sits in that group's queue until someone takes it. */
    teamId: uuid("team_id").references((): AnyPgColumn => teams.id, { onDelete: "set null" }),
    columnId: uuid("column_id")
      .notNull()
      .references(() => boardColumns.id, { onDelete: "cascade" }),
    taskNumber: integer("task_number").notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    description: text("description"),
    priority: taskPriorityEnum("priority").default("medium").notNull(),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    position: doublePrecision("position").notNull(),
    version: integer("version").default(1).notNull(),
    // Planning fields (date-only, "YYYY-MM-DD": no timezone drift between clients).
    startDate: date("start_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    storyPoints: integer("story_points"),
    /** Time estimate in hours (drives workload/capacity; separate from story points). */
    estimateHours: doublePrecision("estimate_hours"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    ...timestamps,
  },
  (t) => [
    index("tasks_org_project_idx").on(t.organizationId, t.projectId),
    index("tasks_column_pos_idx").on(t.columnId, t.position),
    uniqueIndex("tasks_project_number_idx").on(t.projectId, t.taskNumber),
    index("tasks_org_due_idx").on(t.organizationId, t.dueDate),
    index("tasks_parent_idx").on(t.parentId),
    index("tasks_sprint_idx").on(t.sprintId),
  ]
);

// 7a. Sprints (iterations) and their daily snapshots (burndown / burnup / velocity)
export const sprints = pgTable(
  "sprints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    goal: text("goal"),
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),
    status: sprintStatusEnum("status").default("planned").notNull(),
    /** Points in the sprint when it started (the commitment). */
    committedPoints: integer("committed_points"),
    /** Points done when it was completed. */
    completedPoints: integer("completed_points"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("sprints_project_idx").on(t.organizationId, t.projectId, t.status),
    // At most one active sprint per project, enforced by the database.
    uniqueIndex("sprints_one_active_idx").on(t.projectId).where(sql`${t.status} = 'active'`),
    check("sprints_dates_order", sql`${t.startDate} is null or ${t.endDate} is null or ${t.startDate} <= ${t.endDate}`),
  ]
);

export const sprintSnapshots = pgTable(
  "sprint_snapshots",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    sprintId: uuid("sprint_id")
      .notNull()
      .references(() => sprints.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    scopePoints: integer("scope_points").notNull(),
    completedPoints: integer("completed_points").notNull(),
    scopeTasks: integer("scope_tasks").notNull(),
    completedTasks: integer("completed_tasks").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sprintId, t.day] })]
);

// 7b. Checklist items (lightweight to-dos inside a task; not tasks themselves)
export const checklistItems = pgTable(
  "checklist_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    text: varchar("text", { length: 300 }).notNull(),
    done: boolean("done").default(false).notNull(),
    position: doublePrecision("position").notNull(),
    ...timestamps,
  },
  (t) => [index("checklist_task_idx").on(t.organizationId, t.taskId, t.position)]
);

// 7c. Tags (workspace-wide labels) and the task<->tag join
export const tags = pgTable(
  "tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 40 }).notNull(),
    color: varchar("color", { length: 7 }).notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("tags_org_name_idx").on(t.organizationId, t.name)]
);

export const taskTags = pgTable(
  "task_tags",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.tagId] }), index("task_tags_org_idx").on(t.organizationId, t.tagId)]
);

// 7d. Dependencies: `blocker` must finish before `blocked` can proceed
export const taskDependencies = pgTable(
  "task_dependencies",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    blockerId: uuid("blocker_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    blockedId: uuid("blocked_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("deps_org_blocked_idx").on(t.organizationId, t.blockedId),
    check("deps_no_self", sql`${t.blockerId} <> ${t.blockedId}`),
  ]
);

// 7e. Custom fields (per project) and their values per task
export type SelectOption = { id: string; label: string; color: string };
export const customFields = pgTable(
  "custom_fields",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull(),
    type: customFieldTypeEnum("type").notNull(),
    options: jsonb("options").$type<SelectOption[]>().default([]).notNull(),
    position: doublePrecision("position").notNull(),
    ...timestamps,
  },
  (t) => [index("custom_fields_project_idx").on(t.organizationId, t.projectId), uniqueIndex("custom_fields_name_idx").on(t.projectId, t.name)]
);

export const taskFieldValues = pgTable(
  "task_field_values",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customFields.id, { onDelete: "cascade" }),
    /** text: string · number: number · select: option id · date: "YYYY-MM-DD" · person: user id */
    value: jsonb("value").$type<string | number>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.fieldId] }), index("field_values_org_idx").on(t.organizationId, t.fieldId)]
);

// 7f. Co-assignees (the primary assignee stays on tasks.assignee_id) and watchers
export const taskAssignees = pgTable(
  "task_assignees",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.userId] }), index("task_assignees_user_idx").on(t.organizationId, t.userId)]
);

export const taskWatchers = pgTable(
  "task_watchers",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.taskId, t.userId] }), index("task_watchers_user_idx").on(t.organizationId, t.userId)]
);

// 7h. Capacity: workspace work schedule, per-person overrides and time off
/** Hours per weekday, Monday first: [mon, tue, wed, thu, fri, sat, sun]. */
export type WeekHours = [number, number, number, number, number, number, number];

export const workSchedules = pgTable("work_schedules", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  hours: jsonb("hours").$type<WeekHours>().notNull(),
  /** Load at or above this % of capacity is "near capacity". */
  nearThreshold: integer("near_threshold").default(85).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const memberCapacity = pgTable(
  "member_capacity",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    hours: jsonb("hours").$type<WeekHours>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId] })]
);

/** Full days off. userId null = a workspace-wide holiday. */
export const timeOff = pgTable(
  "time_off",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    kind: timeOffKindEnum("kind").default("vacation").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    note: varchar("note", { length: 120 }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("time_off_org_dates_idx").on(t.organizationId, t.startDate, t.endDate),
    check("time_off_dates_order", sql`${t.startDate} <= ${t.endDate}`),
  ]
);

// 7g. Saved views (personal by default; can be shared with the project)
export type SavedViewConfig = {
  view: string;
  filters: Record<string, unknown>;
  sort?: { key: string; dir: "asc" | "desc" } | null;
  groupBy?: string | null;
};
export const savedViews = pgTable(
  "saved_views",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull(),
    config: jsonb("config").$type<SavedViewConfig>().notNull(),
    shared: boolean("shared").default(false).notNull(),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("saved_views_project_idx").on(t.organizationId, t.projectId)]
);

// 7i. Notifications (in-app inbox)
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    kind: notificationKindEnum("kind").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    body: varchar("body", { length: 300 }),
    /** Where clicking the notification goes (app-relative path). */
    link: varchar("link", { length: 300 }),
    /** Optional dedupe key, e.g. one capacity alert per person per day. */
    dedupeKey: varchar("dedupe_key", { length: 120 }),
    readAt: timestamp("read_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("notifications_inbox_idx").on(t.organizationId, t.userId, t.createdAt),
    uniqueIndex("notifications_dedupe_idx").on(t.userId, t.dedupeKey),
  ]
);

// 7j. Time tracking: one running timer per person (endedAt null)
export const timeEntries = pgTable(
  "time_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Duration in minutes (set when stopped or for manual entries). */
    minutes: integer("minutes"),
    note: varchar("note", { length: 200 }),
    manual: boolean("manual").default(false).notNull(),
    /** Counts toward invoices (non-billable time is still on timesheets). */
    billable: boolean("billable").default(true).notNull(),
    /** Set once the time is on an invoice, so it is never billed twice. */
    invoiceId: uuid("invoice_id").references((): AnyPgColumn => invoices.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("time_entries_task_idx").on(t.organizationId, t.taskId),
    index("time_entries_user_idx").on(t.organizationId, t.userId, t.startedAt),
    uniqueIndex("time_entries_one_running_idx").on(t.userId).where(sql`${t.endedAt} is null`),
    check("time_entries_minutes_range", sql`${t.minutes} is null or (${t.minutes} >= 0 and ${t.minutes} <= 1440)`),
  ]
);

// 7k. Attachments (stored in Postgres; small files only)
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    uploadedById: uuid("uploaded_by_id").references(() => users.id, { onDelete: "set null" }),
    filename: varchar("filename", { length: 200 }).notNull(),
    contentType: varchar("content_type", { length: 120 }).notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    ...timestamps,
  },
  (t) => [index("attachments_task_idx").on(t.organizationId, t.taskId)]
);

// 7l. Docs (wiki pages, markdown) linked to tasks
export const docs = pgTable(
  "docs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 160 }).notNull(),
    content: text("content").default("").notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    updatedById: uuid("updated_by_id").references(() => users.id, { onDelete: "set null" }),
    version: integer("version").default(1).notNull(),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("docs_org_updated_idx").on(t.organizationId, t.updatedAt)]
);

export const docTasks = pgTable(
  "doc_tasks",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    docId: uuid("doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.docId, t.taskId] }), index("doc_tasks_task_idx").on(t.organizationId, t.taskId)]
);

// 7m. Goals (OKRs): key results are numeric targets or progress of linked tasks
export const goals = pgTable(
  "goals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 160 }).notNull(),
    description: text("description"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    dueDate: date("due_date", { mode: "string" }),
    ...timestamps,
  },
  (t) => [index("goals_org_idx").on(t.organizationId)]
);

export const keyResults = pgTable(
  "key_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    goalId: uuid("goal_id")
      .notNull()
      .references(() => goals.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 160 }).notNull(),
    kind: keyResultKindEnum("kind").notNull(),
    startValue: doublePrecision("start_value").default(0).notNull(),
    targetValue: doublePrecision("target_value").default(100).notNull(),
    currentValue: doublePrecision("current_value").default(0).notNull(),
    unit: varchar("unit", { length: 20 }),
    position: doublePrecision("position").notNull(),
  },
  (t) => [index("key_results_goal_idx").on(t.organizationId, t.goalId)]
);

export const keyResultTasks = pgTable(
  "key_result_tasks",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    keyResultId: uuid("key_result_id")
      .notNull()
      .references(() => keyResults.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.keyResultId, t.taskId] }), index("kr_tasks_task_idx").on(t.organizationId, t.taskId)]
);

// 7n. Automations: "when <trigger> and <conditions> then <actions>", per project
export type AutomationTrigger =
  | { kind: "task_created" }
  | { kind: "status_changed"; toColumnId: string | null }
  | { kind: "assignee_changed" }
  | { kind: "priority_changed"; to: "low" | "medium" | "high" | "urgent" | null }
  /** Scheduled: once per task when its due date is within N days (0 = due today). */
  | { kind: "due_soon"; days: number }
  /** Scheduled: once per task when it passes its due date unfinished. */
  | { kind: "overdue" }
  /** Scheduled: at a local time, for every open task matching the conditions. weekday: 0 = Monday. */
  | { kind: "schedule"; every: "day" | "weekday" | "week"; weekday?: number; hour: number; timezone: string };
export type AutomationCondition = { field: "priority" | "type" | "assignee" | "tag" | "team" | "status"; op: "is" | "is_not"; value: string | null };
export type AutomationAction =
  | { type: "move_to_status"; columnId: string }
  | { type: "set_assignee"; userId: string | "actor" | null }
  | { type: "set_priority"; priority: "low" | "medium" | "high" | "urgent" }
  | { type: "add_tag"; tagId: string }
  | { type: "assign_to_team"; teamId: string | null }
  | { type: "set_due_in_days"; days: number }
  | { type: "add_comment"; body: string }
  | { type: "notify"; target: "assignee" | "watchers" | "user"; userId?: string | null; message: string };

export const automations = pgTable(
  "automations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    trigger: jsonb("trigger").$type<AutomationTrigger>().notNull(),
    conditions: jsonb("conditions").$type<AutomationCondition[]>().default([]).notNull(),
    actions: jsonb("actions").$type<AutomationAction[]>().notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    runCount: integer("run_count").default(0).notNull(),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("automations_project_idx").on(t.organizationId, t.projectId)]
);

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    ok: boolean("ok").notNull(),
    detail: varchar("detail", { length: 300 }).notNull(),
    ...timestamps,
  },
  (t) => [index("automation_runs_idx").on(t.automationId, t.createdAt)]
);

// 7o. Recurring tasks: when the task reaches Done, the next occurrence is created and the rule moves to it
export const taskRecurrences = pgTable(
  "task_recurrences",
  {
    taskId: uuid("task_id")
      .primaryKey()
      .references(() => tasks.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    frequency: recurrenceFrequencyEnum("frequency").notNull(),
    interval: integer("interval").default(1).notNull(),
    /** How many occurrences have been created so far (for "3rd time" context). */
    occurrences: integer("occurrences").default(0).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [check("task_recurrences_interval", sql`${t.interval} between 1 and 12`)]
);

// 7p. Public API keys (hashed; the token is shown once) and outgoing webhooks
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The key acts as this person, capped at its scope. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    prefix: varchar("prefix", { length: 16 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    scope: apiKeyScopeEnum("scope").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("api_keys_hash_idx").on(t.tokenHash), index("api_keys_org_idx").on(t.organizationId)]
);

export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    url: varchar("url", { length: 500 }).notNull(),
    /** Shared signing secret (HMAC-SHA256); needed in clear to sign, like Stripe/GitHub. */
    secret: varchar("secret", { length: 80 }).notNull(),
    events: jsonb("events").$type<string[]>().notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
    lastStatus: integer("last_status"),
    lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("webhooks_org_idx").on(t.organizationId)]
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: varchar("event", { length: 60 }).notNull(),
    statusCode: integer("status_code"),
    ok: boolean("ok").notNull(),
    durationMs: integer("duration_ms").notNull(),
    error: varchar("error", { length: 300 }),
    ...timestamps,
  },
  (t) => [index("webhook_deliveries_idx").on(t.webhookId, t.createdAt)]
);

// 7q. Groups (teams): QA, Developers, Marketing... with an optional lead
export const teams = pgTable(
  "teams",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull(),
    /** Short handle for @mentions, e.g. "qa" for @qa. */
    handle: varchar("handle", { length: 40 }).notNull(),
    color: varchar("color", { length: 7 }).notNull(),
    description: varchar("description", { length: 300 }),
    leadId: uuid("lead_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("teams_org_handle_idx").on(t.organizationId, t.handle), uniqueIndex("teams_org_name_idx").on(t.organizationId, t.name)]
);

export const teamMembers = pgTable(
  "team_members",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index("team_members_user_idx").on(t.organizationId, t.userId)]
);

// 7r. Read-only share links (no sign-in). Only a hash of the token is stored.
export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** null = the whole workspace (an admin must opt in). */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 80 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    passwordHash: varchar("password_hash", { length: 200 }),
    includeComments: boolean("include_comments").default(false).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    viewCount: integer("view_count").default(0).notNull(),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("share_links_hash_idx").on(t.tokenHash), index("share_links_org_idx").on(t.organizationId)]
);

// 7s. Billing event log: payment-provider webhooks (idempotent by externalId) and platform-owner actions.
export const billingEvents = pgTable(
  "billing_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    source: varchar("source", { length: 20 }).notNull(),
    type: varchar("type", { length: 80 }).notNull(),
    /** Provider event id (webhook-id header): makes webhook handling idempotent. */
    externalId: varchar("external_id", { length: 120 }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    summary: varchar("summary", { length: 300 }),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    ...timestamps,
  },
  (t) => [uniqueIndex("billing_events_external_idx").on(t.externalId), index("billing_events_org_idx").on(t.organizationId, t.createdAt)]
);

// 7t. Scheduled automations: one row per firing so a rule never fires twice for the same occasion.
export const automationFires = pgTable(
  "automation_fires",
  {
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    /** Task id, or "run" for a schedule occurrence. */
    subject: varchar("subject", { length: 40 }).notNull(),
    /** Occasion, e.g. "due:2026-12-01" or "sch:2026-12-01". */
    occasion: varchar("occasion", { length: 40 }).notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.automationId, t.subject, t.occasion] })]
);

/** A lease so only one server instance runs the scheduler at a time. */
export const schedulerLeases = pgTable("scheduler_leases", {
  name: varchar("name", { length: 40 }).primaryKey(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }).notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
});

// 7u. Gantt baselines: a frozen copy of every task's dates to compare plan vs actual.
export const baselines = pgTable(
  "baselines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("baselines_project_idx").on(t.organizationId, t.projectId)]
);

export const baselineTasks = pgTable(
  "baseline_tasks",
  {
    baselineId: uuid("baseline_id")
      .notNull()
      .references(() => baselines.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    startDate: date("start_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
  },
  (t) => [primaryKey({ columns: [t.baselineId, t.taskId] })]
);

// 7v. Whiteboards and mind maps (per project). "revision" bumps on every change so clients know to refetch.
export const whiteboards = pgTable(
  "whiteboards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    kind: whiteboardKindEnum("kind").notNull(),
    revision: integer("revision").default(1).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("whiteboards_project_idx").on(t.organizationId, t.projectId)]
);

export const whiteboardItems = pgTable(
  "whiteboard_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    boardId: uuid("board_id")
      .notNull()
      .references(() => whiteboards.id, { onDelete: "cascade" }),
    kind: whiteboardItemKindEnum("kind").notNull(),
    x: doublePrecision("x").default(0).notNull(),
    y: doublePrecision("y").default(0).notNull(),
    w: doublePrecision("w").default(200).notNull(),
    h: doublePrecision("h").default(120).notNull(),
    text: varchar("text", { length: 2000 }).default("").notNull(),
    color: varchar("color", { length: 7 }).default("#fff4b8").notNull(),
    /** Arrows connect two items; deleting either end deletes the arrow. */
    fromId: uuid("from_id").references((): AnyPgColumn => whiteboardItems.id, { onDelete: "cascade" }),
    toId: uuid("to_id").references((): AnyPgColumn => whiteboardItems.id, { onDelete: "cascade" }),
    /** Mind-map parent; deleting a node deletes its branch. */
    parentId: uuid("parent_id").references((): AnyPgColumn => whiteboardItems.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    z: doublePrecision("z").default(0).notNull(),
    collapsed: boolean("collapsed").default(false).notNull(),
    version: integer("version").default(1).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("whiteboard_items_board_idx").on(t.boardId), index("whiteboard_items_task_idx").on(t.taskId)]
);

// 8. Task comments
export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Set when an automation wrote the comment (shown as the automation, not a person). */
    automationId: uuid("automation_id").references((): AnyPgColumn => automations.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [index("comments_task_idx").on(t.organizationId, t.taskId, t.createdAt)]
);

// 9. Immutable audit log (append-only; written in the same tx as the mutation)
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: varchar("action", { length: 80 }).notNull(),
    entityType: varchar("entity_type", { length: 40 }).notNull(),
    entityId: uuid("entity_id").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull(),
    ...timestamps,
  },
  (t) => [
    index("audit_org_created_idx").on(t.organizationId, t.createdAt),
    index("audit_org_entity_idx").on(t.organizationId, t.entityId),
  ]
);

// 10. Per-org daily AI quota (protects shared free-tier limits)
export const aiUsage = pgTable(
  "ai_usage",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.day] })]
);

/* ================================ Phase 9 ================================ */

// Better Auth two-factor plugin (TOTP secret + backup codes, encrypted by Better Auth).
export const twoFactors = pgTable(
  "two_factors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (t) => [index("two_factors_user_idx").on(t.userId), index("two_factors_secret_idx").on(t.secret)]
);

// Better Auth SSO plugin: one OIDC or SAML provider per workspace, matched by email domain.
export const ssoProviders = pgTable(
  "sso_providers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    issuer: text("issuer").notNull(),
    oidcConfig: text("oidc_config"),
    samlConfig: text("saml_config"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    providerId: text("provider_id").notNull(),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    domainVerified: boolean("domain_verified").default(false),
  },
  (t) => [uniqueIndex("sso_provider_id_idx").on(t.providerId), index("sso_org_idx").on(t.organizationId)]
);

/** Guests see only the projects they're added to, and can comment there. */
export const projectGuests = pgTable(
  "project_guests",
  {
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    addedById: uuid("added_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index("project_guests_user_idx").on(t.organizationId, t.userId)]
);

export type ProjectTemplatePayload = {
  columns: { title: string; color: string | null; wipLimit?: number | null }[];
  fields: { name: string; type: "text" | "number" | "select" | "date" | "person"; options?: string[] }[];
  tags: { name: string; color: string }[];
  tasks: {
    title: string; description?: string | null; type?: "epic" | "story" | "task" | "bug"; priority?: "low" | "medium" | "high" | "urgent";
    column: number; storyPoints?: number | null; estimateHours?: number | null; tags?: string[]; checklist?: string[]; subtasks?: string[];
  }[];
};
export const projectTemplates = pgTable(
  "project_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    description: varchar("description", { length: 300 }),
    payload: jsonb("payload").$type<ProjectTemplatePayload>().notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("project_templates_org_idx").on(t.organizationId)]
);

export type TaskTemplatePayload = {
  title: string; description: string | null; type: "epic" | "story" | "task" | "bug"; priority: "low" | "medium" | "high" | "urgent";
  storyPoints: number | null; estimateHours: number | null; tagIds: string[]; checklist: string[]; subtasks: string[];
};
export const taskTemplates = pgTable(
  "task_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    payload: jsonb("payload").$type<TaskTemplatePayload>().notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("task_templates_project_idx").on(t.organizationId, t.projectId)]
);

export type FormField = { key: string; label: string; required: boolean; help?: string | null };
/** Public intake forms: anyone with the link can submit; each submission becomes a task. */
export const forms = pgTable(
  "forms",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    description: varchar("description", { length: 1000 }),
    token: varchar("token", { length: 40 }).notNull(),
    fields: jsonb("fields").$type<FormField[]>().notNull(),
    columnId: uuid("column_id").references(() => boardColumns.id, { onDelete: "set null" }),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    tagIds: jsonb("tag_ids").$type<string[]>().default([]).notNull(),
    priority: taskPriorityEnum("priority").default("medium").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    submissions: integer("submissions").default(0).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("forms_token_idx").on(t.token), index("forms_project_idx").on(t.organizationId, t.projectId)]
);

export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    remindAt: timestamp("remind_at", { withTimezone: true }).notNull(),
    note: varchar("note", { length: 300 }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("reminders_due_idx").on(t.sentAt, t.remindAt), index("reminders_user_idx").on(t.userId, t.taskId)]
);

/** Per person, per workspace: how they want to hear about things outside the app. */
export const notificationPrefs = pgTable(
  "notification_prefs",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    emailInstant: boolean("email_instant").default(false).notNull(),
    digest: digestEnum("digest").default("off").notNull(),
    push: boolean("push").default(true).notNull(),
    whatsapp: boolean("whatsapp").default(false).notNull(),
    whatsappPhone: varchar("whatsapp_phone", { length: 20 }),
    lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.userId, t.organizationId] })]
);

/** Every email/WhatsApp message we send (body kept only outside production, for the dev outbox). */
export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channel: varchar("channel", { length: 20 }).notNull(), // email | whatsapp
    to: varchar("to", { length: 255 }).notNull(),
    subject: varchar("subject", { length: 300 }).notNull(),
    body: text("body"),
    status: varchar("status", { length: 20 }).notNull(), // sent | logged | failed
    error: varchar("error", { length: 500 }),
    ...timestamps,
  },
  (t) => [index("outbox_created_idx").on(t.createdAt)]
);

/** Slack / Teams / Discord / Google Chat incoming-webhook channels. */
export const chatChannels = pgTable(
  "chat_channels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: chatKindEnum("kind").notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    /** The webhook URL, sealed (AES-GCM) — it is a secret. */
    urlSealed: text("url_sealed").notNull(),
    urlHint: varchar("url_hint", { length: 60 }).notNull(),
    events: jsonb("events").$type<string[]>().notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    failures: integer("failures").default(0).notNull(),
    lastError: varchar("last_error", { length: 300 }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("chat_channels_org_idx").on(t.organizationId)]
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: varchar("p256dh", { length: 200 }).notNull(),
    auth: varchar("auth", { length: 100 }).notNull(),
    userAgent: varchar("user_agent", { length: 300 }),
    ...timestamps,
  },
  (t) => [uniqueIndex("push_endpoint_idx").on(t.endpoint), index("push_user_idx").on(t.userId)]
);

/** Private calendar (ICS) feed per person: due dates and time off in Google / Outlook / Apple Calendar. */
export const calendarFeeds = pgTable("calendar_feeds", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: varchar("token_hash", { length: 64 }).notNull(),
  ...timestamps,
});

/** A GitHub / GitLab repository sending us webhooks. */
export const repoConnections = pgTable(
  "repo_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    provider: repoProviderEnum("provider").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    /** Webhook secret, sealed (needed to verify every delivery). */
    secretSealed: text("secret_sealed").notNull(),
    /** "Fixes ENG-12" in a merged PR moves the task to the last status. */
    autoClose: boolean("auto_close").default(true).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("repo_connections_org_idx").on(t.organizationId)]
);

/** Commits, branches and pull requests that mention a task (ENG-12). */
export const devLinks = pgTable(
  "dev_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id").references(() => repoConnections.id, { onDelete: "set null" }),
    provider: repoProviderEnum("provider").notNull(),
    kind: devLinkKindEnum("kind").notNull(),
    externalId: varchar("external_id", { length: 300 }).notNull(),
    url: text("url").notNull(),
    title: varchar("title", { length: 300 }).notNull(),
    state: devLinkStateEnum("state").notNull(),
    author: varchar("author", { length: 120 }),
    repo: varchar("repo", { length: 200 }),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("dev_links_task_ext_idx").on(t.taskId, t.externalId), index("dev_links_org_idx").on(t.organizationId)]
);

/* -------------------------------------------------------------------------- */
/*                 Live support chat (customers ↔ SyncSprint team)            */
/* -------------------------------------------------------------------------- */

export const supportStatusEnum = pgEnum("support_status", ["open", "closed"]);

/** One conversation per customer at a time; the SyncSprint team answers from /platform/support. */
export const supportConversations = pgTable(
  "support_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** The workspace the customer was in when they started (context only; never grants access). */
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    status: supportStatusEnum("status").default("open").notNull(),
    /** Last page the customer wrote from, for context. */
    lastPage: varchar("last_page", { length: 300 }),
    unreadForUser: integer("unread_for_user").default(0).notNull(),
    unreadForSupport: integer("unread_for_support").default(0).notNull(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).defaultNow().notNull(),
    ...timestamps,
  },
  (t) => [index("support_conv_user_idx").on(t.userId, t.status), index("support_conv_inbox_idx").on(t.status, t.lastMessageAt)]
);

export const supportMessages = pgTable(
  "support_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id").notNull().references(() => supportConversations.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    fromSupport: boolean("from_support").default(false).notNull(),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [index("support_msg_conv_idx").on(t.conversationId, t.createdAt)]
);

/* -------------------------------------------------------------------------- */
/*                               Business modules                              */
/* -------------------------------------------------------------------------- */

// ---- Clients (CRM-lite) ----
export const clients = pgTable(
  "clients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    email: varchar("email", { length: 255 }),
    phone: varchar("phone", { length: 40 }),
    website: varchar("website", { length: 200 }),
    address: varchar("address", { length: 500 }),
    notes: text("notes"),
    /** Default hourly rate in cents for this client's projects (null = fall back to member/workspace rates). */
    defaultRateCents: integer("default_rate_cents"),
    archived: boolean("archived").default(false).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("clients_org_name_idx").on(t.organizationId, t.name), index("clients_org_idx").on(t.organizationId, t.archived)]
);

export const clientContacts = pgTable(
  "client_contacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    email: varchar("email", { length: 255 }),
    phone: varchar("phone", { length: 40 }),
    title: varchar("title", { length: 80 }),
    ...timestamps,
  },
  (t) => [index("client_contacts_client_idx").on(t.organizationId, t.clientId)]
);

// ---- Timesheets & invoicing ----
export const timesheetStatusEnum = pgEnum("timesheet_status", ["draft", "submitted", "approved", "rejected"]);
export const invoiceStatusEnum = pgEnum("invoice_status", ["draft", "sent", "paid", "void"]);

/** Hourly rates. Most specific wins: member+project, project, member, client default, workspace default (both null). */
export const hourlyRates = pgTable(
  "hourly_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    rateCents: integer("rate_cents").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("hourly_rates_scope_idx").on(t.organizationId, sql`coalesce(${t.userId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
    check("hourly_rates_positive", sql`${t.rateCents} >= 0`),
  ]
);

/** One per member per week (Monday). Approved weeks lock their time entries. */
export const timesheets = pgTable(
  "timesheets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    weekStart: date("week_start").notNull(),
    status: timesheetStatusEnum("status").default("draft").notNull(),
    note: varchar("note", { length: 500 }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: varchar("decision_note", { length: 500 }),
    ...timestamps,
  },
  (t) => [uniqueIndex("timesheets_user_week_idx").on(t.organizationId, t.userId, t.weekStart), index("timesheets_status_idx").on(t.organizationId, t.status)]
);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    number: integer("number").notNull(),
    status: invoiceStatusEnum("status").default("draft").notNull(),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date"),
    currency: varchar("currency", { length: 3 }).notNull(),
    subtotalCents: integer("subtotal_cents").default(0).notNull(),
    taxPercent: doublePrecision("tax_percent").default(0).notNull(),
    totalCents: integer("total_cents").default(0).notNull(),
    notes: text("notes"),
    /** Unguessable link for the client to view/print the invoice without signing in. */
    publicToken: varchar("public_token", { length: 40 }).notNull(),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("invoices_org_number_idx").on(t.organizationId, t.number),
    uniqueIndex("invoices_token_idx").on(t.publicToken),
    index("invoices_client_idx").on(t.organizationId, t.clientId),
  ]
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
    description: varchar("description", { length: 300 }).notNull(),
    /** Hours for time lines, units otherwise. */
    quantity: doublePrecision("quantity").notNull(),
    unitCents: integer("unit_cents").notNull(),
    amountCents: integer("amount_cents").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    position: integer("position").default(0).notNull(),
    ...timestamps,
  },
  (t) => [index("invoice_lines_invoice_idx").on(t.invoiceId, t.position)]
);

// ---- Service desk ----
export const deskTicketStatusEnum = pgEnum("desk_ticket_status", ["new", "open", "pending", "resolved", "closed"]);

/** A help desk with a public request portal (/help/<token>) and SLA targets. */
export const desks = pgTable(
  "desks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    /** Ticket refs look like HELP-12. */
    key: varchar("key", { length: 10 }).notNull(),
    intro: varchar("intro", { length: 1000 }),
    portalToken: varchar("portal_token", { length: 40 }).notNull(),
    portalEnabled: boolean("portal_enabled").default(true).notNull(),
    /** Where "Create task" puts escalated tickets (optional). */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    /** SLA targets in minutes (null = none). */
    firstResponseMins: integer("first_response_mins"),
    resolveMins: integer("resolve_mins"),
    ticketCounter: integer("ticket_counter").default(0).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("desks_portal_token_idx").on(t.portalToken), uniqueIndex("desks_org_key_idx").on(t.organizationId, t.key)]
);

export const deskTickets = pgTable(
  "desk_tickets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    deskId: uuid("desk_id").notNull().references(() => desks.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    subject: varchar("subject", { length: 200 }).notNull(),
    status: deskTicketStatusEnum("status").default("new").notNull(),
    priority: taskPriorityEnum("priority").default("medium").notNull(),
    /** portal | email | agent */
    channel: varchar("channel", { length: 10 }).default("portal").notNull(),
    requesterName: varchar("requester_name", { length: 120 }).notNull(),
    requesterEmail: varchar("requester_email", { length: 255 }).notNull(),
    /** Unguessable link the requester uses to follow and reply (only a hash would be safer; the token is random and single-purpose). */
    accessToken: varchar("access_token", { length: 40 }).notNull(),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    firstResponseDueAt: timestamp("first_response_due_at", { withTimezone: true }),
    resolveDueAt: timestamp("resolve_due_at", { withTimezone: true }),
    firstResponseAt: timestamp("first_response_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).defaultNow().notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("desk_tickets_number_idx").on(t.deskId, t.number),
    uniqueIndex("desk_tickets_token_idx").on(t.accessToken),
    index("desk_tickets_queue_idx").on(t.organizationId, t.deskId, t.status, t.lastActivityAt),
    index("desk_tickets_assignee_idx").on(t.organizationId, t.assigneeId, t.status),
  ]
);

export const deskMessages = pgTable(
  "desk_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id").notNull().references(() => deskTickets.id, { onDelete: "cascade" }),
    /** Agent who wrote it (null = the requester). */
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    fromRequester: boolean("from_requester").default(false).notNull(),
    /** Internal notes are never shown to the requester. */
    internal: boolean("internal").default(false).notNull(),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [index("desk_messages_ticket_idx").on(t.ticketId, t.createdAt)]
);

/** Canned replies ("macros"). */
export const deskMacros = pgTable(
  "desk_macros",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    deskId: uuid("desk_id").references(() => desks.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 80 }).notNull(),
    body: text("body").notNull(),
    ...timestamps,
  },
  (t) => [index("desk_macros_org_idx").on(t.organizationId, t.deskId)]
);

// ---- Releases & changelog ----
export const releaseStatusEnum = pgEnum("release_status", ["planned", "released"]);

export const releases = pgTable(
  "releases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 60 }).notNull(),
    status: releaseStatusEnum("status").default("planned").notNull(),
    targetDate: date("target_date"),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    /** Release notes (plain text with simple "- " bullets); generated from tasks, then editable. */
    notes: text("notes"),
    /** Shown on the workspace's public changelog (when the workspace has it on). */
    published: boolean("published").default(false).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("releases_project_name_idx").on(t.projectId, t.name), index("releases_org_idx").on(t.organizationId, t.status, t.releasedAt)]
);

export const releaseTasks = pgTable(
  "release_tasks",
  {
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    releaseId: uuid("release_id").notNull().references(() => releases.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.releaseId, t.taskId] }), index("release_tasks_task_idx").on(t.organizationId, t.taskId)]
);

// ---- Stand-ups & retros ----
export const retroStatusEnum = pgEnum("retro_status", ["collecting", "voting", "done"]);

/** An async daily check-in for a team (or the whole workspace when teamId is null). */
export const standups = pgTable(
  "standups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "cascade" }),
    questions: jsonb("questions").$type<string[]>().notNull(),
    /** ISO weekdays it runs on (1 = Monday). */
    days: jsonb("days").$type<number[]>().notNull(),
    active: boolean("active").default(true).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("standups_org_idx").on(t.organizationId)]
);

export const standupEntries = pgTable(
  "standup_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    standupId: uuid("standup_id").notNull().references(() => standups.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    answers: jsonb("answers").$type<string[]>().notNull(),
    blocked: boolean("blocked").default(false).notNull(),
    /** 1 (rough) .. 5 (great), optional. */
    mood: integer("mood"),
    ...timestamps,
  },
  (t) => [uniqueIndex("standup_entries_one_idx").on(t.standupId, t.userId, t.date), index("standup_entries_date_idx").on(t.organizationId, t.standupId, t.date)]
);

export const retros = pgTable(
  "retros",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 120 }).notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    sprintId: uuid("sprint_id").references(() => sprints.id, { onDelete: "set null" }),
    status: retroStatusEnum("status").default("collecting").notNull(),
    columns: jsonb("columns").$type<string[]>().notNull(),
    /** Hide who wrote each card. */
    anonymous: boolean("anonymous").default(true).notNull(),
    votesPerPerson: integer("votes_per_person").default(5).notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("retros_org_idx").on(t.organizationId, t.createdAt)]
);

export const retroItems = pgTable(
  "retro_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    retroId: uuid("retro_id").notNull().references(() => retros.id, { onDelete: "cascade" }),
    column: varchar("column", { length: 40 }).notNull(),
    body: varchar("body", { length: 500 }).notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** The task an action item became. */
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("retro_items_retro_idx").on(t.retroId)]
);

export const retroVotes = pgTable(
  "retro_votes",
  {
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").notNull().references(() => retroItems.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.itemId, t.userId] })]
);

// ---- Reports center ----
/** A member's emailed copy of a report (weekly or daily). */
export const reportSubscriptions = pgTable(
  "report_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    report: varchar("report", { length: 40 }).notNull(),
    frequency: digestEnum("frequency").default("weekly").notNull(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("report_subs_one_idx").on(t.organizationId, t.userId, t.report)]
);

// ---- Owner growth dashboard ----
/** Daily snapshot of platform numbers, for trend charts (written by the cron). */
export const platformMetricsDaily = pgTable("platform_metrics_daily", {
  day: date("day").primaryKey(),
  mrrCents: integer("mrr_cents").notNull(),
  workspaces: integer("workspaces").notNull(),
  paying: integer("paying").notNull(),
  trialing: integer("trialing").notNull(),
  users: integer("users").notNull(),
  signups: integer("signups").notNull(),
  ...timestamps,
});

/** In-app announcements from the SyncSprint team to every user (or only workspace admins). */
export const announcements = pgTable(
  "announcements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: varchar("title", { length: 120 }).notNull(),
    body: varchar("body", { length: 1000 }).notNull(),
    /** info | new | warning */
    level: varchar("level", { length: 10 }).default("info").notNull(),
    /** all | admins */
    audience: varchar("audience", { length: 10 }).default("all").notNull(),
    linkUrl: varchar("link_url", { length: 300 }),
    startsAt: timestamp("starts_at", { withTimezone: true }).defaultNow().notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("announcements_live_idx").on(t.startsAt, t.endsAt)]
);

export const announcementDismissals = pgTable(
  "announcement_dismissals",
  {
    announcementId: uuid("announcement_id").notNull().references(() => announcements.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.userId] })]
);

export type User = typeof users.$inferSelect;
export type Organization = typeof organizations.$inferSelect;
export type OrgMember = typeof orgMembers.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type BoardColumn = typeof boardColumns.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type OrgRole = (typeof orgRoleEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];
export type ChecklistItem = typeof checklistItems.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type Sprint = typeof sprints.$inferSelect;
export type SprintStatus = (typeof sprintStatusEnum.enumValues)[number];
export type WorkItemType = (typeof workItemTypeEnum.enumValues)[number];
export type CustomField = typeof customFields.$inferSelect;
export type CustomFieldType = (typeof customFieldTypeEnum.enumValues)[number];
export type SavedView = typeof savedViews.$inferSelect;
export type TimeOff = typeof timeOff.$inferSelect;
export type TimeOffKind = (typeof timeOffKindEnum.enumValues)[number];
export type Notification = typeof notifications.$inferSelect;
export type NotificationKind = (typeof notificationKindEnum.enumValues)[number];
export type TimeEntry = typeof timeEntries.$inferSelect;
export type Doc = typeof docs.$inferSelect;
export type Goal = typeof goals.$inferSelect;
export type KeyResult = typeof keyResults.$inferSelect;
export type Automation = typeof automations.$inferSelect;
export type RecurrenceFrequency = (typeof recurrenceFrequencyEnum.enumValues)[number];
export type ApiKey = typeof apiKeys.$inferSelect;
export type Webhook = typeof webhooks.$inferSelect;
export type Plan = (typeof planEnum.enumValues)[number];
export type BillingStatus = (typeof billingStatusEnum.enumValues)[number];
export type Team = typeof teams.$inferSelect;
export type ShareLink = typeof shareLinks.$inferSelect;
export type ProjectStatus = (typeof projectStatusEnum.enumValues)[number];
export type Whiteboard = typeof whiteboards.$inferSelect;
export type WhiteboardItem = typeof whiteboardItems.$inferSelect;
export type WhiteboardItemKind = (typeof whiteboardItemKindEnum.enumValues)[number];
export type ProjectTemplate = typeof projectTemplates.$inferSelect;
export type TaskTemplate = typeof taskTemplates.$inferSelect;
export type Form = typeof forms.$inferSelect;
export type Reminder = typeof reminders.$inferSelect;
export type ChatChannel = typeof chatChannels.$inferSelect;
export type ChatKind = (typeof chatKindEnum.enumValues)[number];
export type RepoConnection = typeof repoConnections.$inferSelect;
export type DevLink = typeof devLinks.$inferSelect;
export type NotificationPrefs = typeof notificationPrefs.$inferSelect;
