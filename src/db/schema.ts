import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export interface ProjectHistoryEntry {
  date: string;
  summary: string;
}

export interface UserSettings {
  autoGeolocation: boolean;
  theme: 'light' | 'dark' | 'system';
  defaultCategory: string;
}

export interface DailyReviewSummary {
  narrative: string;
  done: string[];
  remaining: string[];
  decisions: string[];
  rescheduleSuggestions: { taskId?: number; title: string; reason: string; suggestedDate?: string }[];
  tomorrowFocus: string[];
}

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    // Legacy Firebase UID & Google Subject kept nullable for non-destructive migration of existing rows
    uid: text('uid').unique(),
    googleSub: text('google_sub'),
    email: text('email').notNull(),
    passwordHash: text('password_hash'),
    emailVerifiedAt: timestamp('email_verified_at'),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    // Legacy display columns kept in sync so no existing data or queries break
    displayName: text('display_name'),
    photoUrl: text('photo_url'),
    role: text('role').notNull().default('user'), // admin | user
    isActive: boolean('is_active').notNull().default(true),
    comment: text('comment'),
    settingsJson: jsonb('settings_json').$type<UserSettings>().notNull().default({
      autoGeolocation: true,
      theme: 'light',
      defaultCategory: 'Работа',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    lastLoginAt: timestamp('last_login_at'),
  },
  (table) => [
    uniqueIndex('users_google_sub_idx').on(table.googleSub),
    uniqueIndex('users_email_norm_idx').on(sql`lower(btrim(${table.email}))`),
    check('users_role_check', sql`${table.role} IN ('admin', 'user')`),
  ],
);

export const allowedEmails = pgTable(
  'allowed_emails',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull(),
    assignedRole: text('assigned_role').notNull().default('user'), // admin | user
    isActive: boolean('is_active').notNull().default(true),
    comment: text('comment'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('allowed_emails_email_norm_idx').on(sql`lower(btrim(${table.email}))`),
    check('allowed_emails_role_check', sql`${table.assignedRole} IN ('admin', 'user')`),
  ],
);

export interface PendingAuthPayload {
  name?: string | null;
  passwordHash?: string | null;
}

export const userSessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    deviceLabel: text('device_label'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    lastUsedAt: timestamp('last_used_at').defaultNow().notNull(),
  },
  (table) => [
    index('user_sessions_user_id_idx').on(table.userId),
    index('user_sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const emailVerificationCodes = pgTable(
  'email_verification_codes',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(), // register | login | reset_password
    codeHash: text('code_hash').notNull(),
    payloadJson: jsonb('payload_json').$type<PendingAuthPayload | null>(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('email_verification_codes_email_purpose_idx').on(
      sql`lower(btrim(${table.email}))`,
      table.purpose,
    ),
    index('email_verification_codes_expires_at_idx').on(table.expiresAt),
    check(
      'email_verification_codes_purpose_check',
      sql`${table.purpose} IN ('register', 'login', 'reset_password')`,
    ),
  ],
);

export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    targetUserId: integer('target_user_id'),
    targetEmail: text('target_email'),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('admin_audit_logs_created_at_idx').on(table.createdAt)],
);

export const appConfig = pgTable('app_config', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const categories = pgTable(
  'categories',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('categories_user_name_idx').on(table.userId, table.name)],
);

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  goal: text('goal').notNull().default(''),
  status: text('status').notNull().default('active'), // idea | active | paused | completed | archived
  historyJson: jsonb('history_json').$type<ProjectHistoryEntry[]>().notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const notes = pgTable('notes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  originalText: text('original_text').notNull(),
  processedSummary: text('processed_summary').notNull(),
  type: text('type').notNull().default('thought'), // thought | idea | task | reminder | decision | fact | event | question
  category: text('category').notNull().default('Работа'),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  parentCaptureId: text('parent_capture_id'),
  contentHash: text('content_hash').notNull(),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  locationLabel: text('location_label'),
  clarificationQuestion: text('clarification_question'),
  isArchived: boolean('is_archived').notNull().default(false),
  archivedAt: timestamp('archived_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tasks = pgTable('tasks', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status').notNull().default('new'), // new | in_progress | done | deferred | cancelled
  priority: text('priority').notNull().default('normal'), // low | normal | high | critical
  dueDate: text('due_date'), // YYYY-MM-DD or null (never invented)
  category: text('category').notNull().default('Задачи'),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  sourceNoteId: integer('source_note_id').references(() => notes.id, { onDelete: 'set null' }),
  contentHash: text('content_hash').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const decisions = pgTable('decisions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  sourceNoteId: integer('source_note_id').references(() => notes.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const dailyReviews = pgTable('daily_reviews', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  reviewDate: text('review_date').notNull(), // YYYY-MM-DD
  summaryJson: jsonb('summary_json').$type<DailyReviewSummary>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  categories: many(categories),
  projects: many(projects),
  notes: many(notes),
  tasks: many(tasks),
  decisions: many(decisions),
  dailyReviews: many(dailyReviews),
  sessions: many(userSessions),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(users, { fields: [projects.userId], references: [users.id] }),
  notes: many(notes),
  tasks: many(tasks),
  decisions: many(decisions),
}));

export const notesRelations = relations(notes, ({ one, many }) => ({
  owner: one(users, { fields: [notes.userId], references: [users.id] }),
  project: one(projects, { fields: [notes.projectId], references: [projects.id] }),
  tasks: many(tasks),
  decisions: many(decisions),
}));

export const tasksRelations = relations(tasks, ({ one }) => ({
  owner: one(users, { fields: [tasks.userId], references: [users.id] }),
  project: one(projects, { fields: [tasks.projectId], references: [projects.id] }),
  sourceNote: one(notes, { fields: [tasks.sourceNoteId], references: [notes.id] }),
}));

export const decisionsRelations = relations(decisions, ({ one }) => ({
  owner: one(users, { fields: [decisions.userId], references: [users.id] }),
  project: one(projects, { fields: [decisions.projectId], references: [projects.id] }),
  sourceNote: one(notes, { fields: [decisions.sourceNoteId], references: [notes.id] }),
}));
