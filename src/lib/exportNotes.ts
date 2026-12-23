import type { NoteRecord, ProjectRecord } from '../shared/types';
import { getTodayIso } from './utils';

function toExcelDateSerial(iso: string): number | null {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  const localAsUtcMs = Date.UTC(
    dt.getFullYear(),
    dt.getMonth(),
    dt.getDate(),
    dt.getHours(),
    dt.getMinutes(),
    dt.getSeconds(),
  );
  // Excel's epoch offset relative to Unix epoch (1970-01-01)
  return localAsUtcMs / 86400000 + 25569;
}

export async function exportNotesToExcel(
  notes: NoteRecord[],
  projects: ProjectRecord[],
  options?: { filePrefix?: string; sheetName?: string },
): Promise<void> {
  if (notes.length === 0) return;

  const XLSX = await import('xlsx');

  const projectMap = new Map<number, string>();
  for (const project of projects) {
    projectMap.set(project.id, project.name);
  }

  const headers = ['Описание задачи', 'Исходный текст', 'Проект', 'Дата и время'];
  const sheetRows: Array<Array<{ t: 's'; v: string } | { t: 'n'; v: number; z: string }>> = [
    headers.map((h) => ({ t: 's', v: h })),
  ];

  for (const note of notes) {
    const projectName = note.projectId !== null ? (projectMap.get(note.projectId) ?? '') : '';
    const excelSerial = toExcelDateSerial(note.createdAt);

    sheetRows.push([
      { t: 's', v: note.processedSummary ?? '' },
      { t: 's', v: note.originalText ?? '' },
      { t: 's', v: projectName },
      excelSerial !== null
        ? { t: 'n', v: excelSerial, z: 'dd.mm.yyyy hh:mm' }
        : { t: 's', v: note.createdAt ?? '' },
    ]);
  }

  const ws = XLSX.utils.aoa_to_sheet(sheetRows);

  ws['!cols'] = [
    { wch: 44 }, // Описание задачи
    { wch: 58 }, // Исходный текст
    { wch: 26 }, // Проект
    { wch: 19 }, // Дата и время
  ];

  ws['!autofilter'] = { ref: `A1:D${sheetRows.length}` };

  const wb = XLSX.utils.book_new();
  const sheetName = (options?.sheetName ?? 'Мои записи').slice(0, 31);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);

  const filePrefix = options?.filePrefix ?? 'Мои_записи';
  const filename = `${filePrefix}_${getTodayIso()}.xlsx`;
  XLSX.writeFile(wb, filename, { compression: true });
}
