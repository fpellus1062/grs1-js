const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const db = require('../src/config/db');
const { exportarXlsx } = require('../src/services/cuadranteExport.service');
const { exportarCuadranteSchema } = require('../src/validators/asignaciones.validator');

function mockQueries(t, cuadrante = true) {
  const calls = [];
  t.mock.method(db, 'query', async (query, params) => {
    const sql = typeof query === 'string' ? query : query.text;
    calls.push({ sql, params: params || query.values });
    if (sql.includes('FROM cuadrantes_planificacion')) {
      return { rows: cuadrante ? [{ nombre: 'Cuadrante invierno' }] : [] };
    }
    if (sql.includes('FROM agentes ag')) return { rows: [
      { id: 1, tip: 'A', nombre: 'Ana', peloton: 'Primero', peloton_color: '#112233' },
      { id: 2, tip: 'B', nombre: 'Luis', peloton: 'Segundo' },
    ] };
    if (sql.includes('FROM asignaciones_borrador ab') || sql.includes('FROM asignaciones asig')) {
      return { rows: [
        { agente_id: 1, fecha: '2026-02-01', actividad: 'S1', actividad_nombre: 'Servicio uno', actividad_color: '#ff0000', hora_inicio: '08:00:00', hora_fin: '12:00:00', duracion_horas: '04:00:00', observaciones: 'Aviso' },
        { agente_id: 1, fecha: '2026-02-01', actividad: 'S2', actividad_nombre: 'Servicio dos', actividad_color: '#00ff00', hora_inicio: '13:00:00', hora_fin: '15:00:00', duracion_horas: '02:00:00' },
      ] };
    }
    if (sql.includes('FROM actividades')) return { rows: [
      { actividad: 'S1', nombre: 'Servicio uno' },
      { actividad: 'S2', nombre: 'Servicio dos' },
      { actividad: 'S3', nombre: 'Actividad no asignada' },
    ] };
    throw new Error('Consulta inesperada: ' + sql);
  });
  return calls;
}

async function exportWorkbook(options) {
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    send(buffer) { this.buffer = buffer; },
  };
  await exportarXlsx(response, {
    anio: 2026, mes: 2, ars_unidad_id: 'GRS1', user: { nombre: 'Usuario de prueba' },
    ...options,
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(response.buffer);
  return { workbook, response };
}

test('exporta título, filtros, actividades sin horas e inventario completo', async (t) => {
  const calls = mockQueries(t);
  const { workbook, response } = await exportWorkbook({
    cuadrante_id: 7, borrador_id: 8, fechas: ['2026-02-01', '2026-02-02'],
  });
  assert.equal(response.code, 200);
  assert.match(response.headers['Content-Disposition'], /\.xlsx"/);
  assert.deepEqual(calls.find((call) => call.sql.includes('FROM cuadrantes_planificacion')).params,
    [7, 'GRS1', 2026, 2]);
  const sheet = workbook.getWorksheet('Cuadrante');
  assert.match(sheet.getCell('A1').value,
    /^Cuadrante: Cuadrante invierno \| Exportado: \d{1,2}\/\d{1,2}\/\d{2,4},? \d{1,2}:\d{2}:\d{2} \| Usuario: Usuario de prueba$/);
  assert.equal(sheet.getCell('A2').value, 'Pelotón');
  assert.equal(sheet.getCell('I3').value, 'S1 - Servicio uno\nS2 - Servicio dos');
  assert.doesNotMatch(sheet.getCell('I3').note, /\d{2}:\d{2}/);
  assert.equal(sheet.getCell('I3').fill.fgColor.argb, 'FFFF0000');
  assert.equal(sheet.getCell('K3').value, 6);
  assert.equal(sheet.getCell('I5').value, 6);
  assert.equal(sheet.autoFilter, 'A2:K4');
  assert.equal(sheet.views[0].ySplit, 2);
  assert.ok(sheet.getRow(3).height >= 24);
  const inventory = workbook.getWorksheet('Actividades');
  assert.equal(inventory.getCell('A4').value, 'S3');
  assert.equal(inventory.getCell('B4').value, 'Actividad no asignada');
  assert.equal(inventory.autoFilter, 'A1:B4');
});

test('la exportación por día conserva sus columnas e incorpora el inventario', async (t) => {
  mockQueries(t);
  const { workbook } = await exportWorkbook({ modo: 'por_dia', fechas: ['2026-02-01'] });
  const sheet = workbook.getWorksheet('2026-02-01');
  assert.equal(sheet.getCell('A1').value, 'Pelotón ID');
  assert.equal(sheet.getCell('Q2').value, '08:00');
  assert.equal(workbook.getWorksheet('Actividades').getCell('A4').value, 'S3');
});

test('rechaza un cuadrante ajeno al período o unidad', async (t) => {
  mockQueries(t, false);
  await assert.rejects(exportWorkbook({ cuadrante_id: 7 }), /no corresponde al período o unidad/);
  assert.ok(exportarCuadranteSchema.validate({ anio: 2026, mes: 2, cuadrante_id: -1 }).error);
  assert.equal(exportarCuadranteSchema.validate({ anio: 2026, mes: 2, cuadrante_id: 7 }).error, undefined);
});
