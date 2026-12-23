import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  categories,
  dailyReviews,
  decisions,
  notes,
  projects,
  tasks,
  users,
  type DailyReviewSummary,
  type ProjectHistoryEntry,
  type UserSettings,
} from './schema.ts';
import { DEFAULT_CATEGORIES } from '../shared/types.ts';
import { toUserProfile } from './adminQueries.ts';

async function assertOwnedProjectId(userId: number, projectId: number | null | undefined): Promise<number | null> {
  if (!projectId) return null;
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .limit(1);
  return rows.length > 0 ? projectId : null;
}

async function assertOwnedNoteId(userId: number, noteId: number | null | undefined): Promise<number | null> {
  if (!noteId) return null;
  const rows = await db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.id, noteId), eq(notes.userId, userId)))
    .limit(1);
  return rows.length > 0 ? noteId : null;
}

export function computeContentHash(text: string): string {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function wrapDbError(label: string, error: unknown): never {
  console.error(`Database error (${label}):`, error);
  throw new Error('Ошибка работы с базой данных. Попробуйте повторить запрос позже.', {
    cause: error,
  });
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string | null,
  photoUrl?: string | null,
) {
  try {
    const existing = await db
      .insert(users)
      .values({
        uid,
        email: email || '',
        displayName: displayName ?? null,
        photoUrl: photoUrl ?? null,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: email || '',
          displayName: displayName ?? null,
          photoUrl: photoUrl ?? null,
          updatedAt: new Date(),
        },
      })
      .returning();

    const user = existing[0];
    const existingCats = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.userId, user.id));

    if (existingCats.length === 0) {
      await db
        .insert(categories)
        .values(
          DEFAULT_CATEGORIES.map((name, idx) => ({
            userId: user.id,
            name,
            isDefault: true,
            sortOrder: idx,
          })),
        )
        .onConflictDoNothing();
    }

    return user;
  } catch (error) {
    wrapDbError('getOrCreateUser', error);
  }
}

export async function updateUserSettings(userId: number, patch: Partial<UserSettings>) {
  try {
    const [current] = await db.select().from(users).where(eq(users.id, userId));
    if (!current) throw new Error('User not found');
    const merged: UserSettings = {
      autoGeolocation: patch.autoGeolocation ?? current.settingsJson.autoGeolocation,
      theme: patch.theme ?? current.settingsJson.theme,
      defaultCategory: patch.defaultCategory ?? current.settingsJson.defaultCategory,
    };
    const [updated] = await db
      .update(users)
      .set({ settingsJson: merged, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();
    return updated;
  } catch (error) {
    wrapDbError('updateUserSettings', error);
  }
}

export async function getBootstrapData(userId: number) {
  try {
    const [userRow] = await db.select().from(users).where(eq(users.id, userId));
    const [catRows, projRows, noteRows, taskRows, decRows, reviewRows] = await Promise.all([
      db
        .select()
        .from(categories)
        .where(eq(categories.userId, userId))
        .orderBy(categories.sortOrder, categories.name),
      db
        .select()
        .from(projects)
        .where(eq(projects.userId, userId))
        .orderBy(desc(projects.updatedAt)),
      db
        .select()
        .from(notes)
        .where(eq(notes.userId, userId))
        .orderBy(desc(notes.createdAt)),
      db
        .select()
        .from(tasks)
        .where(eq(tasks.userId, userId))
        .orderBy(desc(tasks.createdAt)),
      db
        .select()
        .from(decisions)
        .where(eq(decisions.userId, userId))
        .orderBy(desc(decisions.createdAt)),
      db
        .select()
        .from(dailyReviews)
        .where(eq(dailyReviews.userId, userId))
        .orderBy(desc(dailyReviews.createdAt))
        .limit(14),
    ]);

    return {
      user: toUserProfile(userRow),
      categories: catRows.map((c) => ({
        id: c.id,
        name: c.name,
        isDefault: c.isDefault,
        sortOrder: c.sortOrder,
      })),
      projects: projRows.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        goal: p.goal,
        status: p.status,
        historyJson: p.historyJson ?? [],
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      })),
      notes: noteRows.map((n) => ({
        id: n.id,
        originalText: n.originalText,
        processedSummary: n.processedSummary,
        type: n.type,
        category: n.category,
        tags: n.tags ?? [],
        projectId: n.projectId,
        parentCaptureId: n.parentCaptureId,
        latitude: n.latitude,
        longitude: n.longitude,
        locationLabel: n.locationLabel,
        clarificationQuestion: n.clarificationQuestion,
        isArchived: n.isArchived ?? false,
        archivedAt: n.archivedAt ? n.archivedAt.toISOString() : null,
        createdAt: n.createdAt.toISOString(),
        updatedAt: n.updatedAt.toISOString(),
      })),
      tasks: taskRows.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate,
        category: t.category,
        projectId: t.projectId,
        sourceNoteId: t.sourceNoteId,
        createdAt: t.createdAt.toISOString(),
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
        updatedAt: t.updatedAt.toISOString(),
      })),
      decisions: decRows.map((d) => ({
        id: d.id,
        title: d.title,
        description: d.description,
        projectId: d.projectId,
        sourceNoteId: d.sourceNoteId,
        createdAt: d.createdAt.toISOString(),
      })),
      dailyReviews: reviewRows.map((r) => ({
        id: r.id,
        reviewDate: r.reviewDate,
        summaryJson: r.summaryJson,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  } catch (error) {
    wrapDbError('getBootstrapData', error);
  }
}

export async function addCategory(userId: number, name: string) {
  try {
    const clean = name.trim();
    const existing = await db
      .select()
      .from(categories)
      .where(and(eq(categories.userId, userId), eq(categories.name, clean)));
    if (existing.length > 0) return existing[0];

    const all = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.userId, userId));
    const [created] = await db
      .insert(categories)
      .values({ userId, name: clean, isDefault: false, sortOrder: all.length })
      .returning();
    return created;
  } catch (error) {
    wrapDbError('addCategory', error);
  }
}

export async function removeCategory(userId: number, id: number) {
  try {
    const [deleted] = await db
      .delete(categories)
      .where(and(eq(categories.id, id), eq(categories.userId, userId), eq(categories.isDefault, false)))
      .returning();
    return deleted ?? null;
  } catch (error) {
    wrapDbError('removeCategory', error);
  }
}

export async function ensureCategoryExists(userId: number, name: string) {
  const clean = name.trim();
  if (!clean) return;
  try {
    await db
      .insert(categories)
      .values({ userId, name: clean, isDefault: false, sortOrder: 99 })
      .onConflictDoNothing();
  } catch (error) {
    console.error('ensureCategoryExists warning:', error);
  }
}

export async function createNote(
  userId: number,
  input: {
    originalText: string;
    processedSummary: string;
    type: string;
    category: string;
    tags: string[];
    projectId?: number | null;
    parentCaptureId?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    locationLabel?: string | null;
    clarificationQuestion?: string | null;
    isArchived?: boolean;
    archivedAt?: Date | null;
    skipDuplicateCheck?: boolean;
  },
) {
  try {
    const hash = computeContentHash(`${input.type}|${input.processedSummary}|${input.originalText}`);
    if (!input.skipDuplicateCheck) {
      const dup = await db
        .select()
        .from(notes)
        .where(and(eq(notes.userId, userId), eq(notes.contentHash, hash)))
        .limit(1);
      if (dup.length > 0) {
        return { duplicate: true as const, note: dup[0] };
      }
    }
    await ensureCategoryExists(userId, input.category);
    const ownedProjectId = await assertOwnedProjectId(userId, input.projectId);
    const isArchived = input.isArchived ?? false;
    const [created] = await db
      .insert(notes)
      .values({
        userId,
        originalText: input.originalText,
        processedSummary: input.processedSummary,
        type: input.type,
        category: input.category,
        tags: input.tags,
        projectId: ownedProjectId,
        parentCaptureId: input.parentCaptureId ?? null,
        contentHash: hash,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        locationLabel: input.locationLabel ?? null,
        clarificationQuestion: input.clarificationQuestion ?? null,
        isArchived,
        archivedAt: isArchived ? (input.archivedAt ?? new Date()) : null,
      })
      .returning();
    return { duplicate: false as const, note: created };
  } catch (error) {
    wrapDbError('createNote', error);
  }
}

export async function updateNote(
  userId: number,
  noteId: number,
  patch: {
    originalText?: string;
    processedSummary?: string;
    type?: string;
    category?: string;
    tags?: string[];
    projectId?: number | null;
    clarificationQuestion?: string | null;
    isArchived?: boolean;
  },
) {
  try {
    if (patch.category) await ensureCategoryExists(userId, patch.category);
    const [existing] = await db
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), eq(notes.userId, userId)));
    if (!existing) return null;

    const nextSummary = patch.processedSummary ?? existing.processedSummary;
    const nextOriginal = patch.originalText ?? existing.originalText;
    const nextType = patch.type ?? existing.type;

    const nextProjectId =
      patch.projectId === undefined
        ? existing.projectId
        : await assertOwnedProjectId(userId, patch.projectId);

    const nextIsArchived =
      patch.isArchived === undefined ? existing.isArchived : patch.isArchived;
    let nextArchivedAt = existing.archivedAt;
    if (nextIsArchived && !existing.isArchived) {
      nextArchivedAt = new Date();
    } else if (!nextIsArchived && existing.isArchived) {
      nextArchivedAt = null;
    }

    const [updated] = await db
      .update(notes)
      .set({
        originalText: nextOriginal,
        processedSummary: nextSummary,
        type: nextType,
        category: patch.category ?? existing.category,
        tags: patch.tags ?? existing.tags,
        projectId: nextProjectId,
        clarificationQuestion:
          patch.clarificationQuestion === undefined
            ? existing.clarificationQuestion
            : patch.clarificationQuestion,
        isArchived: nextIsArchived,
        archivedAt: nextArchivedAt,
        contentHash: computeContentHash(`${nextType}|${nextSummary}|${nextOriginal}`),
        updatedAt: new Date(),
      })
      .where(and(eq(notes.id, noteId), eq(notes.userId, userId)))
      .returning();

    return updated;
  } catch (error) {
    wrapDbError('updateNote', error);
  }
}

export async function setNotesArchived(
  userId: number,
  noteIds: number[],
  isArchived: boolean,
) {
  try {
    const uniqueIds = Array.from(new Set(noteIds));
    if (uniqueIds.length === 0) return [];
    const now = new Date();
    const updatedNotes = await db
      .update(notes)
      .set({
        isArchived,
        archivedAt: isArchived ? now : null,
        updatedAt: now,
      })
      .where(and(eq(notes.userId, userId), inArray(notes.id, uniqueIds)))
      .returning();
    return updatedNotes;
  } catch (error) {
    wrapDbError('setNotesArchived', error);
  }
}

export async function deleteNote(userId: number, noteId: number) {
  try {
    const [deleted] = await db
      .delete(notes)
      .where(and(eq(notes.id, noteId), eq(notes.userId, userId)))
      .returning();
    return deleted ?? null;
  } catch (error) {
    wrapDbError('deleteNote', error);
  }
}

export async function assignNotesToProject(userId: number, projectId: number, noteIds: number[]) {
  try {
    const uniqueIds = Array.from(new Set(noteIds));
    if (uniqueIds.length === 0) return { projectFound: true, updatedNotes: [] };

    const [proj] = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
      .limit(1);

    if (!proj) return { projectFound: false, updatedNotes: [] };

    const updatedNotes = await db
      .update(notes)
      .set({ projectId, updatedAt: new Date() })
      .where(and(eq(notes.userId, userId), inArray(notes.id, uniqueIds)))
      .returning();

    if (updatedNotes.length === 1) {
      await appendProjectHistory(userId, projectId, `Привязана запись: «${updatedNotes[0].processedSummary}»`);
    } else if (updatedNotes.length > 1) {
      await appendProjectHistory(userId, projectId, `Привязано записей: ${updatedNotes.length}`);
    }

    return { projectFound: true, projectName: proj.name, updatedNotes };
  } catch (error) {
    wrapDbError('assignNotesToProject', error);
  }
}

export async function createTask(
  userId: number,
  input: {
    title: string;
    description?: string;
    status?: string;
    priority?: string;
    dueDate?: string | null;
    category?: string;
    projectId?: number | null;
    sourceNoteId?: number | null;
    skipDuplicateCheck?: boolean;
  },
) {
  try {
    const hash = computeContentHash(input.title);
    if (!input.skipDuplicateCheck) {
      const dup = await db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.userId, userId),
            eq(tasks.contentHash, hash),
            inArray(tasks.status, ['new', 'in_progress', 'deferred']),
          ),
        )
        .limit(1);
      if (dup.length > 0) {
        return { duplicate: true as const, task: dup[0] };
      }
    }

    const category = input.category || 'Задачи';
    await ensureCategoryExists(userId, category);

    const status = input.status || 'new';
    const ownedProjectId = await assertOwnedProjectId(userId, input.projectId);
    const ownedSourceNoteId = await assertOwnedNoteId(userId, input.sourceNoteId);
    const [created] = await db
      .insert(tasks)
      .values({
        userId,
        title: input.title.trim(),
        description: (input.description ?? '').trim(),
        status,
        priority: input.priority || 'normal',
        dueDate: input.dueDate || null,
        category,
        projectId: ownedProjectId,
        sourceNoteId: ownedSourceNoteId,
        contentHash: hash,
        completedAt: status === 'done' ? new Date() : null,
      })
      .returning();

    if (created.projectId) {
      await appendProjectHistory(userId, created.projectId, `Добавлена задача: ${created.title}`);
    }

    return { duplicate: false as const, task: created };
  } catch (error) {
    wrapDbError('createTask', error);
  }
}

export async function updateTask(
  userId: number,
  taskId: number,
  patch: {
    title?: string;
    description?: string;
    status?: string;
    priority?: string;
    dueDate?: string | null;
    category?: string;
    projectId?: number | null;
  },
) {
  try {
    const [existing] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)));
    if (!existing) return null;

    if (patch.category) await ensureCategoryExists(userId, patch.category);

    const nextStatus = patch.status ?? existing.status;
    let completedAt = existing.completedAt;
    if (nextStatus === 'done' && existing.status !== 'done') {
      completedAt = new Date();
    } else if (nextStatus !== 'done' && existing.status === 'done') {
      completedAt = null;
    }

    const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
    const nextProjectId =
      patch.projectId === undefined
        ? existing.projectId
        : await assertOwnedProjectId(userId, patch.projectId);

    const [updated] = await db
      .update(tasks)
      .set({
        title: nextTitle,
        description: patch.description ?? existing.description,
        status: nextStatus,
        priority: patch.priority ?? existing.priority,
        dueDate: patch.dueDate === undefined ? existing.dueDate : patch.dueDate || null,
        category: patch.category ?? existing.category,
        projectId: nextProjectId,
        contentHash: computeContentHash(nextTitle),
        completedAt,
        updatedAt: new Date(),
      })
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)))
      .returning();

    if (nextStatus === 'done' && existing.status !== 'done' && updated.projectId) {
      await appendProjectHistory(userId, updated.projectId, `Выполнена задача: ${updated.title}`);
    }

    return updated;
  } catch (error) {
    wrapDbError('updateTask', error);
  }
}

export async function deleteTask(userId: number, taskId: number) {
  try {
    const [deleted] = await db
      .delete(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)))
      .returning();
    return deleted ?? null;
  } catch (error) {
    wrapDbError('deleteTask', error);
  }
}

export async function createProject(
  userId: number,
  input: {
    name: string;
    description?: string;
    goal?: string;
    status?: string;
  },
) {
  try {
    const history: ProjectHistoryEntry[] = [
      { date: new Date().toISOString(), summary: `Проект создан: «${input.name.trim()}»` },
    ];
    const [created] = await db
      .insert(projects)
      .values({
        userId,
        name: input.name.trim(),
        description: (input.description ?? '').trim(),
        goal: (input.goal ?? '').trim(),
        status: input.status || 'active',
        historyJson: history,
      })
      .returning();
    return created;
  } catch (error) {
    wrapDbError('createProject', error);
  }
}

export async function appendProjectHistory(userId: number, projectId: number, summary: string) {
  try {
    const [proj] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
    if (!proj) return;
    const nextHistory = [
      { date: new Date().toISOString(), summary },
      ...(proj.historyJson ?? []),
    ].slice(0, 50);
    await db
      .update(projects)
      .set({ historyJson: nextHistory, updatedAt: new Date() })
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
  } catch (error) {
    console.error('appendProjectHistory error:', error);
  }
}

export async function updateProject(
  userId: number,
  projectId: number,
  patch: {
    name?: string;
    description?: string;
    goal?: string;
    status?: string;
    historyEntry?: string;
  },
) {
  try {
    const [existing] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
    if (!existing) return null;

    const history = [...(existing.historyJson ?? [])];
    if (patch.historyEntry) {
      history.unshift({ date: new Date().toISOString(), summary: patch.historyEntry });
    } else if (patch.status && patch.status !== existing.status) {
      history.unshift({
        date: new Date().toISOString(),
        summary: `Статус изменён: ${existing.status} → ${patch.status}`,
      });
    }

    const [updated] = await db
      .update(projects)
      .set({
        name: patch.name !== undefined ? patch.name.trim() : existing.name,
        description: patch.description ?? existing.description,
        goal: patch.goal ?? existing.goal,
        status: patch.status ?? existing.status,
        historyJson: history.slice(0, 50),
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
      .returning();

    return updated;
  } catch (error) {
    wrapDbError('updateProject', error);
  }
}

export async function deleteProject(userId: number, projectId: number) {
  try {
    const [deleted] = await db
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
      .returning();
    return deleted ?? null;
  } catch (error) {
    wrapDbError('deleteProject', error);
  }
}

export async function createDecision(
  userId: number,
  input: {
    title: string;
    description?: string;
    projectId?: number | null;
    sourceNoteId?: number | null;
  },
) {
  try {
    const ownedProjectId = await assertOwnedProjectId(userId, input.projectId);
    const ownedSourceNoteId = await assertOwnedNoteId(userId, input.sourceNoteId);
    const [created] = await db
      .insert(decisions)
      .values({
        userId,
        title: input.title.trim(),
        description: (input.description ?? '').trim(),
        projectId: ownedProjectId,
        sourceNoteId: ownedSourceNoteId,
      })
      .returning();

    if (created.projectId) {
      await appendProjectHistory(userId, created.projectId, `Принято решение: ${created.title}`);
    }
    return created;
  } catch (error) {
    wrapDbError('createDecision', error);
  }
}

export async function deleteDecision(userId: number, decisionId: number) {
  try {
    const [deleted] = await db
      .delete(decisions)
      .where(and(eq(decisions.id, decisionId), eq(decisions.userId, userId)))
      .returning();
    return deleted ?? null;
  } catch (error) {
    wrapDbError('deleteDecision', error);
  }
}

export async function saveDailyReview(
  userId: number,
  reviewDate: string,
  summaryJson: DailyReviewSummary,
) {
  try {
    const [created] = await db
      .insert(dailyReviews)
      .values({ userId, reviewDate, summaryJson })
      .returning();
    return created;
  } catch (error) {
    wrapDbError('saveDailyReview', error);
  }
}
