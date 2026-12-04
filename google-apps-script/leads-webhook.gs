const SPREADSHEET_ID = getRequiredScriptProperty('SPREADSHEET_ID');
const SHEET_NAME = 'Заявки';
const WEBHOOK_SECRET = getRequiredScriptProperty('WEBHOOK_SECRET');
const DRIVE_FOLDER_ID = '';
const DRIVE_FOLDER_NAME = 'Файлы заявок с сайта';
const SHARE_FILES_WITH_LINK = true;
const ARCHIVE_SHEET_NAME = 'Архив';
const ARCHIVE_AFTER_DAYS = 30;
const ARCHIVE_STATUSES = ['Успешно', 'Отказ'];
const DEFAULT_HEADERS = [
  '№',
  'Дата заявки',
  'Время',
  'Клиент',
  'Телефон',
  'Услуга',
  'Комментарий клиента',
  'Файлы',
  'Статус',
  'Ответственный',
  'Следующий шаг',
  'Комментарий менеджера',
];

function getRequiredScriptProperty(name) {
  const value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) {
    throw new Error(`Missing required script property: ${name}`);
  }
  return value;
}

function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const secret = String((e && e.parameter && e.parameter.secret) || '');

    if (!isAuthorized(secret || String(payload.secret || ''))) {
      return jsonResponse({
        ok: false,
        message: 'Unauthorized webhook request.',
      });
    }

    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sheet = spreadsheet.getSheetByName(SHEET_NAME) || spreadsheet.getSheets()[0];
    if (!sheet) {
      return jsonResponse({
        ok: false,
        message: `No writable sheet found in spreadsheet.`,
      });
    }

    ensureHeaders(sheet);

    const createdAt = String(payload.createdAt || new Date().toISOString());
    const files = Array.isArray(payload.files) ? payload.files : [];
    const driveFiles = saveFilesToDrive(files, String(payload.leadId || ''), createdAt);
    const rowData = {
      '№': String(payload.leadId || ''),
      'ID заявки': String(payload.leadId || ''),
      'Дата заявки': String(payload.date || formatDateOnly(createdAt)),
      'Дата': String(payload.date || formatDateOnly(createdAt)),
      'Время': String(payload.time || formatTimeOnly(createdAt)),
      'Клиент': String(payload.name || ''),
      'Имя': String(payload.name || ''),
      'Телефон': String(payload.phone || ''),
      'Услуга': String(payload.service || 'Не выбрана'),
      'Комментарий клиента': String(payload.comment || ''),
      'Комментарий': String(payload.comment || ''),
      'Файлы': buildFilesLabel(driveFiles),
      'Источник': String(payload.source || 'Сайт'),
      'Статус': 'Новая',
      'Ответственный': String(payload.manager || ''),
      'Следующий шаг': 'Позвонить клиенту',
      'Комментарий менеджера': String(payload.managerComment || ''),
    };
    const headers = getHeaders(sheet);
    const row = headers.map((header) => rowData[header] || '');

    sheet.appendRow(row);
    const appendedRow = sheet.getLastRow();
    applyTimeFormatByHeader(sheet, headers, appendedRow, 1);
    preserveStatusValidationFromAbove(sheet, appendedRow, headers);
    applyFilesRichText(sheet, appendedRow, headers, driveFiles);

    return jsonResponse({
      ok: true,
      message: 'Lead appended to Google Sheets.',
      driveFiles,
    });
  } catch (error) {
    return jsonResponse({
      ok: false,
      message: error && error.message ? error.message : 'Unexpected Apps Script error.',
    });
  }
}

function isAuthorized(secret) {
  return Boolean(secret) && secret === WEBHOOK_SECRET;
}

function setupSheet() {
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = spreadsheet.getSheetByName(SHEET_NAME) || spreadsheet.getSheets()[0];
  migrateSheetLayout(sheet);
  ensureArchiveSheet(spreadsheet);
}

function runDailyMaintenance() {
  archiveClosedLeads();
}

function archiveClosedLeads() {
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sourceSheet = spreadsheet.getSheetByName(SHEET_NAME) || spreadsheet.getSheets()[0];
  if (!sourceSheet) return;

  const archiveSheet = ensureArchiveSheet(spreadsheet);
  const headers = getHeaders(sourceSheet);
  const lastRow = sourceSheet.getLastRow();
  const lastColumn = sourceSheet.getLastColumn();
  if (lastRow <= 1 || lastColumn <= 0) return;

  const statusIndex = headers.indexOf('Статус');
  const dateIndex = headers.indexOf('Дата заявки');
  const timeIndex = headers.indexOf('Время');
  if (statusIndex < 0 || dateIndex < 0) return;

  const data = sourceSheet.getRange(2, 1, lastRow - 1, lastColumn).getValues();
  const now = Date.now();
  const thresholdMs = ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const normalize = (value) => String(value || '').trim().toLowerCase();
  const closedStatuses = ARCHIVE_STATUSES.map(normalize);
  const rowsToArchive = [];
  const sourceRowsToArchive = [];

  data.forEach((row, index) => {
    const status = normalize(row[statusIndex]);
    const createdAt = parseLeadDateTime(row, dateIndex, timeIndex);
    const isClosed = closedStatuses.includes(status);
    const isExpired =
      ARCHIVE_AFTER_DAYS <= 0 ? true : createdAt > 0 ? now - createdAt >= thresholdMs : false;

    if (isClosed && isExpired) {
      rowsToArchive.push(row);
      sourceRowsToArchive.push(index + 2);
      return;
    }
  });

  if (!rowsToArchive.length) return;

  const archiveLastRow = archiveSheet.getLastRow();
  if (archiveLastRow <= 0) {
    archiveSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  const archiveStartRow = archiveSheet.getLastRow() + 1;
  archiveSheet.getRange(archiveStartRow, 1, rowsToArchive.length, lastColumn).setValues(rowsToArchive);
  applyArchivedFilesRichText(sourceSheet, archiveSheet, headers, sourceRowsToArchive, archiveStartRow);
  applyTimeFormatByHeader(archiveSheet, headers, archiveStartRow, rowsToArchive.length);

  sourceRowsToArchive
    .slice()
    .sort((a, b) => b - a)
    .forEach((rowIndex) => sourceSheet.deleteRow(rowIndex));
}

function applyArchivedFilesRichText(sourceSheet, archiveSheet, headers, sourceRows, archiveStartRow) {
  const filesColumn = headers.indexOf('Файлы') + 1;
  if (!filesColumn || !sourceRows.length) return;

  sourceRows.forEach((sourceRow, index) => {
    const sourceCell = sourceSheet.getRange(sourceRow, filesColumn);
    const archiveCell = archiveSheet.getRange(archiveStartRow + index, filesColumn);

    const richText = sourceCell.getRichTextValue();
    if (richText && richText.getText()) {
      archiveCell.setRichTextValue(richText);
    }

    const note = sourceCell.getNote();
    if (note) {
      archiveCell.setNote(note);
    }
  });
}

function backfillArchiveFilesLinks() {
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  const archiveSheet = spreadsheet.getSheetByName(ARCHIVE_SHEET_NAME);
  if (!archiveSheet) return;

  const headers = getHeaders(archiveSheet);
  const leadIdColumn = headers.indexOf('№') + 1;
  const filesColumn = headers.indexOf('Файлы') + 1;
  const lastRow = archiveSheet.getLastRow();
  if (!filesColumn || !leadIdColumn || lastRow <= 1) return;

  const rowCount = lastRow - 1;
  const leadIds = archiveSheet.getRange(2, leadIdColumn, rowCount, 1).getDisplayValues();
  const values = archiveSheet.getRange(2, filesColumn, rowCount, 1).getDisplayValues();
  const notes = archiveSheet.getRange(2, filesColumn, rowCount, 1).getNotes();
  const richTextValues = archiveSheet.getRange(2, filesColumn, rowCount, 1).getRichTextValues();
  const driveFolder = getDriveFolder();

  for (let i = 0; i < rowCount; i += 1) {
    const currentRich = richTextValues[i][0];
    if (hasAnyLinkInRichText(currentRich)) continue;

    const rawText = String(values[i][0] || '').trim();
    const noteText = String(notes[i][0] || '').trim();
    let urls = extractUrls(rawText || noteText);
    if (!urls.length) {
      const leadId = String(leadIds[i][0] || '').trim();
      if (leadId) {
        urls = findDriveFileUrlsByLeadId(driveFolder, leadId);
      }
    }
    if (!urls.length) continue;

    const labels = urls.map((_, index) => (urls.length === 1 ? 'Открыть файл' : `Файл ${index + 1}`));
    const text = labels.join('\n');
    const builder = SpreadsheetApp.newRichTextValue().setText(text);
    let start = 0;
    labels.forEach((label, index) => {
      const end = start + label.length;
      builder.setLinkUrl(start, end, urls[index]);
      start = end + 1;
    });

    archiveSheet.getRange(i + 2, filesColumn).setRichTextValue(builder.build());
  }
}

function findDriveFileUrlsByLeadId(folder, leadId) {
  const escapedLeadId = String(leadId || '').replace(/'/g, "\\'");
  if (!escapedLeadId) return [];

  const files = folder.searchFiles(`title contains '${escapedLeadId}' and trashed = false`);
  const matched = [];
  while (files.hasNext()) {
    const file = files.next();
    const name = String(file.getName() || '');
    if (name.indexOf(`-${leadId}-`) >= 0 || name.indexOf(leadId) >= 0) {
      matched.push(file);
    }
  }

  matched.sort((a, b) => String(a.getName()).localeCompare(String(b.getName())));
  return matched.map((file) => file.getUrl());
}

function hasAnyLinkInRichText(richText) {
  if (!richText) return false;
  if (richText.getLinkUrl && richText.getLinkUrl()) return true;
  if (!richText.getRuns) return false;
  const runs = richText.getRuns() || [];
  return runs.some((run) => run && run.getLinkUrl && run.getLinkUrl());
}

function extractUrls(value) {
  const text = String(value || '');
  const matches = text.match(/https?:\/\/[^\s|]+/g);
  if (!matches || !matches.length) return [];

  const uniq = [];
  matches.forEach((url) => {
    const clean = String(url).trim().replace(/[),.;]+$/g, '');
    if (clean && uniq.indexOf(clean) < 0) {
      uniq.push(clean);
    }
  });
  return uniq;
}

function ensureHeaders(sheet) {
  if (sheet.getLastRow() > 0) return;
  sheet.appendRow(DEFAULT_HEADERS);
}

function ensureArchiveSheet(spreadsheet) {
  const existing = spreadsheet.getSheetByName(ARCHIVE_SHEET_NAME);
  if (existing) {
    if (existing.getLastRow() <= 0) {
      existing.getRange(1, 1, 1, DEFAULT_HEADERS.length).setValues([DEFAULT_HEADERS]);
    }
    return existing;
  }

  const archiveSheet = spreadsheet.insertSheet(ARCHIVE_SHEET_NAME);
  archiveSheet.getRange(1, 1, 1, DEFAULT_HEADERS.length).setValues([DEFAULT_HEADERS]);
  return archiveSheet;
}

function migrateSheetLayout(sheet) {
  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastRow === 0 || lastColumn === 0) {
    sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length).setValues([DEFAULT_HEADERS]);
    return;
  }

  const currentHeaders = getHeaders(sheet);
  const values = lastRow > 1
    ? sheet.getRange(2, 1, lastRow - 1, lastColumn).getValues()
    : [];

  const migratedRows = values.map((row) => {
    const oldRow = {};
    currentHeaders.forEach((header, index) => {
      oldRow[header] = row[index] || '';
    });

    return DEFAULT_HEADERS.map((header) => {
      switch (header) {
        case '№':
          return oldRow['№'] || oldRow['ID заявки'] || '';
        case 'Дата заявки':
          return oldRow['Дата заявки'] || oldRow['Дата'] || '';
        case 'Клиент':
          return oldRow['Клиент'] || oldRow['Имя'] || '';
        case 'Комментарий клиента':
          return oldRow['Комментарий клиента'] || oldRow['Комментарий'] || '';
        case 'Статус':
          return oldRow['Статус'] || oldRow['С...'] || 'Новая';
        case 'Следующий шаг':
          return oldRow['Следующий шаг'] || '';
        default:
          return oldRow[header] || '';
      }
    });
  });

  sheet.clearContents();
  sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length).setValues([DEFAULT_HEADERS]);

  if (migratedRows.length) {
    sheet.getRange(2, 1, migratedRows.length, DEFAULT_HEADERS.length).setValues(migratedRows);
    restoreMigratedFileLinks(sheet, currentHeaders, values);
  }
}

function restoreMigratedFileLinks(sheet, oldHeaders, oldValues) {
  const oldFilesIndex = oldHeaders.indexOf('Файлы');
  const newFilesIndex = DEFAULT_HEADERS.indexOf('Файлы');
  if (oldFilesIndex < 0 || newFilesIndex < 0) return;

  oldValues.forEach((row, index) => {
    const rawFiles = String(row[oldFilesIndex] || '').trim();
    if (!rawFiles) return;

    const links = parseLinksFromText(rawFiles);
    if (!links.length) return;

    const rowIndex = index + 2;
    const text = links.map((link) => link.label).join('\n');
    const builder = SpreadsheetApp.newRichTextValue().setText(text);
    let start = 0;
    links.forEach((link) => {
      const end = start + link.label.length;
      builder.setLinkUrl(start, end, link.url);
      start = end + 1;
    });

    sheet.getRange(rowIndex, newFilesIndex + 1).setRichTextValue(builder.build());
  });
}

function parseLinksFromText(value) {
  return String(value || '')
    .split(/\s*\|\s*|\n+/)
    .map((item, index) => {
      const urlMatch = item.match(/https?:\/\/\S+/);
      if (!urlMatch) return null;
      return {
        label: index === 0 ? 'Открыть файл' : `Файл ${index + 1}`,
        url: urlMatch[0],
      };
    })
    .filter(Boolean);
}

function getHeaders(sheet) {
  return sheet
    .getRange(1, 1, 1, sheet.getLastColumn())
    .getDisplayValues()[0]
    .map((header) => String(header || '').trim());
}

function buildFilesLabel(files) {
  if (!files.length) return '';
  if (files.length === 1) return 'Открыть файл';
  return `Открыть файлы (${files.length})`;
}

function preserveStatusValidationFromAbove(sheet, rowIndex, headers) {
  const columnIndex = headers.indexOf('Статус') + 1;
  if (!columnIndex || rowIndex < 3) return;

  const currentCell = sheet.getRange(rowIndex, columnIndex);
  const aboveCell = sheet.getRange(rowIndex - 1, columnIndex);
  const aboveValidation = aboveCell.getDataValidation();
  if (!aboveValidation || currentCell.getDataValidation()) return;

  currentCell.setDataValidation(aboveValidation);
}

function saveFilesToDrive(files, leadId, createdAt) {
  if (!files.length) return [];

  const folder = getDriveFolder();
  const datePrefix = Utilities.formatDate(new Date(createdAt), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');

  return files
    .map((file, index) => {
      const sourceUrl = String((file && file.url) || '').trim();
      if (!sourceUrl) return null;

      const originalName = String((file && file.name) || `file-${index + 1}`).trim();
      const response = UrlFetchApp.fetch(sourceUrl, {
        followRedirects: true,
        muteHttpExceptions: true,
      });

      const status = response.getResponseCode();
      if (status < 200 || status >= 300) {
        throw new Error(`Failed to fetch uploaded file ${originalName}: HTTP ${status}`);
      }

      const blob = response.getBlob();
      const driveName = `${datePrefix}-${leadId || 'lead'}-${index + 1}-${sanitizeDriveFileName(originalName)}`;
      const driveFile = folder.createFile(blob.setName(driveName));

      if (SHARE_FILES_WITH_LINK) {
        driveFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      }

      return {
        name: originalName,
        url: driveFile.getUrl(),
        id: driveFile.getId(),
      };
    })
    .filter(Boolean);
}

function getDriveFolder() {
  if (DRIVE_FOLDER_ID) {
    return DriveApp.getFolderById(DRIVE_FOLDER_ID);
  }

  const folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  if (folders.hasNext()) {
    return folders.next();
  }

  return DriveApp.createFolder(DRIVE_FOLDER_NAME);
}

function sanitizeDriveFileName(value) {
  return String(value || 'file').replace(/[\\/:*?"<>|#%{}~&]/g, '_').slice(0, 140);
}

function applyFilesRichText(sheet, rowIndex, headers, files) {
  const columnIndex = headers.indexOf('Файлы') + 1;
  if (!columnIndex || !files.length) return;

  const links = files
    .map((file, index) => ({
      label: files.length === 1 ? 'Открыть файл' : `Файл ${index + 1}`,
      name: String((file && file.name) || '').trim(),
      url: String((file && file.url) || '').trim(),
    }))
    .filter((file) => file.url);

  if (!links.length) return;

  const text = links.map((file) => file.label).join('\n');
  const builder = SpreadsheetApp.newRichTextValue().setText(text);
  let start = 0;
  links.forEach((file) => {
    const end = start + file.label.length;
    builder.setLinkUrl(start, end, file.url);
    start = end + 1;
  });

  const cell = sheet.getRange(rowIndex, columnIndex);
  cell.setRichTextValue(builder.build());
  cell.setNote(links.map((file) => `${file.name || file.label}: ${file.url}`).join('\n'));
}

function formatDateOnly(value) {
  return Utilities.formatDate(new Date(value), Session.getScriptTimeZone(), 'dd.MM.yyyy');
}

function formatTimeOnly(value) {
  return Utilities.formatDate(new Date(value), Session.getScriptTimeZone(), 'HH:mm:ss');
}

function formatDateTime(value) {
  return Utilities.formatDate(new Date(value), Session.getScriptTimeZone(), 'dd.MM.yyyy HH:mm:ss');
}

function parseRussianDateTime(value) {
  if (!value) return 0;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return value.getTime();
  }

  const text = String(value).trim();
  const match = text.match(/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return 0;

  const day = Number(match[1]);
  const month = Number(match[2]) - 1;
  const year = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] || '0');
  return new Date(year, month, day, hour, minute, second).getTime();
}

function parseLeadDateTime(row, dateIndex, timeIndex) {
  const dateText = String(dateIndex >= 0 ? row[dateIndex] || '' : '').trim();
  if (!dateText) return 0;
  const timeText = String(timeIndex >= 0 ? row[timeIndex] || '' : '').trim();
  return parseRussianDateTime(`${dateText} ${timeText || '00:00:00'}`);
}

function applyTimeFormatByHeader(sheet, headers, startRow, rowCount) {
  if (!sheet || !Array.isArray(headers) || rowCount <= 0) return;
  const timeColumn = headers.indexOf('Время') + 1;
  if (!timeColumn) return;
  sheet.getRange(startRow, timeColumn, rowCount, 1).setNumberFormat('HH:mm:ss');
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}
