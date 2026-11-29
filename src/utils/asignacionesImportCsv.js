const { TextDecoder } = require('util');
const { DateTime } = require('luxon');
const XLSX = require('xlsx');
const ApiError = require('./ApiError');

function cleanValue(value) {
  const text = String(value == null ? '' : value).trim();
  return text.length >= 2 && text.startsWith("'") && text.endsWith("'")
    ? text.slice(1, -1).trim()
    : text;
}

function parseAsignacionesCsv(buffer) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch (error) {
    throw new ApiError(400, 'El fichero debe estar codificado en UTF-8');
  }
  const workbook = XLSX.read(text.replace(/^\uFEFF/, ''), {
    type: 'string',
    FS: ';',
    raw: true,
  });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = sheet
    ? XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', blankrows: true })
    : [];
  const errors = [];
  const items = [];
  const seen = new Map();
  let firstRow = true;

  rows.forEach((row, index) => {
    const values = row.map(cleanValue);
    if (values.every((value) => !value)) return;
    const line = index + 1;
    if (firstRow && values[0].toLowerCase() === 'tip') {
      firstRow = false;
      const headers = values.map((value) => value.toLowerCase());
      if (headers.length !== 4 || headers.join(';') !== 'tip;fecha;actividad;pernocta') {
        errors.push({ fila: line, error: 'Cabecera esperada: TIP;fecha;actividad;pernocta' });
      }
      return;
    }
    firstRow = false;
    if (values.length !== 4) {
      errors.push({ fila: line, error: 'La fila debe tener cuatro columnas separadas por punto y coma' });
      return;
    }

    const [tipRaw, fechaRaw, actividadRaw, pernoctaRaw] = values;
    const tip = tipRaw.toUpperCase();
    const actividad = actividadRaw.toUpperCase();
    const fecha = DateTime.fromFormat(fechaRaw, 'dd/MM/yyyy', { zone: 'utc' });
    const pernoctaValue = pernoctaRaw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const rowErrors = [];
    if (!tip) rowErrors.push('TIP obligatorio');
    if (!fecha.isValid || fecha.toFormat('dd/MM/yyyy') !== fechaRaw) {
      rowErrors.push('fecha inválida (use DD/MM/AAAA)');
    }
    if (!actividad) rowErrors.push('actividad obligatoria');
    if (pernoctaValue !== 'si' && pernoctaValue !== 'no') {
      rowErrors.push('pernocta debe ser Sí o No');
    }
    if (rowErrors.length) {
      errors.push({ fila: line, error: rowErrors.join('; ') });
      return;
    }
    const fechaIso = fecha.toISODate();
    const key = `${tip}|${fechaIso}`;
    if (seen.has(key)) {
      errors.push({ fila: line, error: `TIP y fecha duplicados (fila ${seen.get(key)})` });
      return;
    }
    seen.set(key, line);
    items.push({ fila: line, tip, fecha: fechaIso, actividad, pernocta: pernoctaValue === 'si' });
  });

  if (!items.length && !errors.length) {
    errors.push({ fila: 0, error: 'El fichero no contiene asignaciones' });
  }
  if (errors.length) throw new ApiError(400, 'El fichero contiene errores; no se ha importado ninguna fila', { errores: errors });
  return items;
}

module.exports = { parseAsignacionesCsv };
