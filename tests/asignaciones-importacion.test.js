const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones.service');
const exportService = require('../src/services/cuadranteExport.service');
const controller = require('../src/controllers/asignaciones.controller');
const { exportarCuadranteSchema } = require('../src/validators/asignaciones.validator');
const { parseAsignacionesCsv } = require('../src/utils/asignacionesImportCsv');

test('interpreta cabecera opcional, comillas y pernoctas sin alterar el TIP', () => {
  const csv = Buffer.from("\uFEFFTIP;fecha;actividad;pernocta\nZ99999Z;21/06/2026;'AC';Sí\nA00001B;22/06/2026;\"EX\";No");
  assert.deepEqual(parseAsignacionesCsv(csv), [
    { fila: 2, tip: 'Z99999Z', fecha: '2026-06-21', actividad: 'AC', pernocta: true },
    { fila: 3, tip: 'A00001B', fecha: '2026-06-22', actividad: 'EX', pernocta: false },
  ]);
  assert.equal(parseAsignacionesCsv(Buffer.from('Z99999Z;21/06/2026;AC;No'))[0].fila, 1);
});

function mockExport(t, options = {}) {
  const rows = options.rows || [
    { id: 1, agente_id: 11, tip: 'Z99999Z', fecha: '2026-06-21', actividad_id: 21, actividad: 'AC', turno_id: 1 },
    { id: 2, agente_id: 12, tip: 'A00001B', fecha: '2026-06-22', actividad_id: 22, actividad: 'EX', turno_id: 99999 },
  ];
  const queries = [];
  t.mock.method(db, 'query', async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('FROM cuadrantes_planificacion cp')) return { rows: options.sinCuadrante ? [] : [{ id: 5 }] };
    if (sql.includes('FROM asignaciones_borrador ab')) return { rows };
    if (sql.includes('FROM agentes')) return { rows: options.agentes || [{ id: 11, tip: 'Z99999Z' }, { id: 12, tip: 'A00001B' }] };
    if (sql.includes('FROM actividades')) return { rows: options.actividades || [{ codigo: 'AC' }, { codigo: 'EX' }] };
    if (sql.includes('FROM turnos')) return { rows: options.turnos || [{ id_turno: 1 }, { id_turno: 99999 }] };
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const headers = {};
  const response = {
    setHeader(name, value) { headers[name] = value; },
    send(value) { this.body = value; },
  };
  return { queries, response, headers };
}

test('exporta el borrador y los días del cuadrante en CSV compatible con la importación', async (t) => {
  const { queries, response, headers } = mockExport(t);
  await exportService.exportarCsvIntercambio(response, {
    anio: 2026, mes: 6, borrador_id: 8, cuadrante_id: 5, ars_unidad_id: 'GRS1',
  });
  assert.match(headers['Content-Type'], /^text\/csv; charset=utf-8$/);
  assert.match(headers['Content-Disposition'], /asignaciones_2026_06_intercambio\.csv/);
  assert.ok(response.body.startsWith('\uFEFFTIP;fecha;actividad;pernocta\r\n'));
  assert.deepEqual(parseAsignacionesCsv(Buffer.from(response.body)), [
    { fila: 2, tip: 'Z99999Z', fecha: '2026-06-21', actividad: 'AC', pernocta: false },
    { fila: 3, tip: 'A00001B', fecha: '2026-06-22', actividad: 'EX', pernocta: true },
  ]);
  assert.match(queries[1].sql, /cuadrantes_planificacion_dias/);
  assert.deepEqual(queries[1].params, [8, 'GRS1', 5]);
  const { services } = mockImport(t);
  await service.importarCsv(Buffer.from(response.body), 5, 8, { id: 4 }, 'GRS1');
  assert.deepEqual(services.map((params) => params[2]), [[21], [22]]);
});

test('rechaza la exportación si los datos no caben en el CSV importable', async (t) => {
  const base = { id: 1, agente_id: 11, tip: 'Z99999Z', fecha: '2026-06-21', actividad_id: 21, actividad: 'AC', turno_id: 1 };
  for (const [options, expected] of [
    [{ rows: [base, { ...base, actividad_id: 22, actividad: 'EX' }] }, /varias actividades/],
    [{ rows: [{ ...base, actividad_id: null, actividad: null }] }, /actividad válidos/],
    [{ rows: [base], agentes: [{ id: 99, tip: 'Z99999Z' }] }, /único agente activo/],
    [{ rows: [base], actividades: [{ codigo: 'AC' }, { codigo: 'AC' }] }, /no es único/],
    [{ rows: [base], turnos: [] }, /turno necesario/],
    [{ sinCuadrante: true }, /no corresponden/],
  ]) {
    await t.test(expected.source, async (t) => {
      const { response } = mockExport(t, options);
      await assert.rejects(exportService.exportarCsvIntercambio(response, {
        anio: 2026, mes: 6, borrador_id: 8, cuadrante_id: 5, ars_unidad_id: 'GRS1',
      }), expected);
      assert.equal(response.body, undefined);
    });
  }
});

test('escapa delimitadores y protege valores interpretables como fórmulas sin alterar la importación', async (t) => {
  const { response } = mockExport(t, {
    rows: [
      { id: 1, agente_id: 11, tip: 'Z99999Z', fecha: '2026-06-21', actividad_id: 21, actividad: 'A;"1"', turno_id: 1 },
      { id: 2, agente_id: 12, tip: 'A00001B', fecha: '2026-06-22', actividad_id: 22, actividad: '=SUMA(1)', turno_id: 1 },
    ],
    actividades: [{ codigo: 'A;"1"' }, { codigo: '=SUMA(1)' }],
  });
  await exportService.exportarCsvIntercambio(response, {
    anio: 2026, mes: 6, borrador_id: 8, cuadrante_id: 5, ars_unidad_id: 'GRS1',
  });
  assert.match(response.body, /"'?A;""1"""/);
  assert.match(response.body, /;'=SUMA\(1\)';No/);
  assert.deepEqual(parseAsignacionesCsv(Buffer.from(response.body)).map((item) => item.actividad), ['A;"1"', '=SUMA(1)']);
});

test('el controlador acepta el formato CSV y usa el cuadrante y borrador indicados', async (t) => {
  const { value, error } = exportarCuadranteSchema.validate({
    anio: '2026', mes: '6', borrador_id: '8', cuadrante_id: '5', formato: 'csv',
  });
  assert.equal(error, undefined);
  let payload;
  t.mock.method(exportService, 'exportarCsvIntercambio', async (_res, data) => { payload = data; });
  await controller.exportarCuadrante({ query: value, arsId: 'GRS1', user: { id: 4 } }, {}, (err) => { throw err; });
  assert.equal(payload.cuadrante_id, 5);
  assert.equal(payload.borrador_id, 8);
  assert.equal(payload.ars_unidad_id, 'GRS1');
});

test('el menú solicita y descarga el CSV del cuadrante seleccionado', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones.js'), 'utf8');
  const start = source.indexOf('  function ensureAsigExportGroupBindings()');
  const end = source.indexOf('  function normalizeManualReglaOverride', start);
  assert.ok(start >= 0 && end > start);
  const section = fs.readFileSync(path.join(__dirname, '..', 'public', 'includes', 'asignaciones', 'section.html'), 'utf8');
  assert.match(section, /id="btnExportCsvAsig"/);
  let click;
  let requested;
  let downloaded;
  const app = { asignacionesState: { cuadranteSeleccionado: { id: 5 }, borradores: [{ id: 8, nombre: 'Junio' }] } };
  const document = {
    querySelector: () => null,
    getElementById: () => null,
    addEventListener: (_name, handler) => { click = handler; },
    createElement: () => ({ click() { downloaded = this.download; }, remove() {} }),
    body: { appendChild() {} },
  };
  const asig = {
    getPeriodo: () => ({ anio: 2026, mes: 6 }),
    getSelectedBorradorId: () => 8,
    headers: () => ({}),
    showAlert: (message) => { throw new Error(message); },
  };
  const init = vm.runInNewContext(`(function () { ${source.slice(start, end)} return ensureAsigExportGroupBindings; })()`, {
    document, app, _: asig, URLSearchParams,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    fetch: async (url) => {
      requested = url;
      return { ok: true, blob: async () => ({}), headers: { get: () => 'attachment; filename="intercambio.csv"' } };
    },
  });
  init();
  await click({
    target: { closest: (selector) => selector.includes('#btnExportCsvAsig') ? { id: 'btnExportCsvAsig' } : null },
    preventDefault() {},
  });
  const params = new URLSearchParams(requested.split('?')[1]);
  assert.equal(params.get('formato'), 'csv');
  assert.equal(params.get('cuadrante_id'), '5');
  assert.equal(params.get('borrador_id'), '8');
  assert.equal(downloaded, 'intercambio.csv');
});

test('rechaza fechas, pernoctas y celdas duplicadas antes de importar', () => {
  const csv = Buffer.from('Z99999Z;31/02/2026;AC;No\nZ99999Z;21/06/2026;AC;Sí\nZ99999Z;21/06/2026;EX;No\nA00001B;22/06/2026;AC;quizá');
  assert.throws(() => parseAsignacionesCsv(csv), (error) => {
    assert.deepEqual(error.details.errores.map((item) => item.fila), [1, 3, 4]);
    return true;
  });
  assert.throws(() => parseAsignacionesCsv(Buffer.from([0xff, 0xfe])), /UTF-8/);
});

function mockImport(t, options = {}) {
  const commands = [];
  const writes = [];
  const services = [];
  const logs = [];
  const borrador = { id: 8, anio: 2026, mes: 6, propietario_id: 4, estado: 'borrador', nombre: 'Junio', version: 1, ...options.borrador };
  const previous = {
    id: 12, agente_id: 11, fecha: '2026-06-21', revision: 3,
    turno_id: 1, observaciones: 'Mantener', prev_actividades: [99],
  };
  const client = {
    release() {},
    async query(sql, params = []) {
      commands.push(sql.trim());
      if (sql.includes('FROM cuadrantes_planificacion\n')) {
        return { rows: options.cuadrantes || [{ id: 5, anio_referencia: 2026, mes_referencia: 6, estado: 'activo' }] };
      }
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [borrador] };
      if (sql.includes("estado IN ('validado', 'modificado')") && sql.includes('LIMIT 1')) {
        return { rows: options.canonico ? [options.canonico] : [] };
      }
      if (sql.includes('FROM agentes\n')) return { rows: options.agentes || [{ id: 11, tip: 'Z99999Z' }, { id: 12, tip: 'A00001B' }] };
      if (sql.includes('FROM actividades\n')) return { rows: options.actividades || [
        { id_actividad: 21, codigo: 'AC', disponible: 'Normal' },
        { id_actividad: 22, codigo: 'EX', disponible: 'Pernocta' },
      ] };
      if (sql.includes('FROM cuadrantes_planificacion_dias')) return { rows: [{ fecha: '2026-06-21' }, { fecha: '2026-06-22' }] };
      if (sql.includes('SELECT id_turno FROM turnos')) return { rows: options.turnos || [{ id_turno: 1 }, { id_turno: 99999 }] };
      if (sql.includes('SELECT revision, observaciones')) {
        return { rows: params[1] === 11 ? [previous] : [] };
      }
      if (sql.includes('array_remove(array_agg(bs.actividad_id)')) {
        return { rows: params[1] === 11 ? [previous] : [] };
      }
      if (sql.includes('UPDATE asignaciones_borrador\n')) {
        writes.push({ kind: 'update', params });
        return { rows: params[7] === 11 ? [{ id: 12 }] : [] };
      }
      if (sql.startsWith('SELECT id FROM asignaciones_borrador WHERE')) return { rows: [] };
      if (sql.includes('INSERT INTO asignaciones_borrador\n')) {
        writes.push({ kind: 'insert', params });
        if (options.conflictOnInsert) {
          const error = new Error('conflicto concurrente');
          error.code = '23505';
          error.constraint = 'uq_borrador_agente_fecha';
          throw error;
        }
        return { rows: [{ id: 13 }] };
      }
      if (sql.includes('INSERT INTO asignaciones_borrador_servicios')) {
        services.push(params);
        if (options.failSecondService && services.length === 2) throw new Error('fallo de escritura');
        if (options.deadlockOnce && services.length === 2) {
          const error = new Error('interbloqueo');
          error.code = '40P01';
          throw error;
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO asignaciones_log')) {
        logs.push(params);
        return { rows: [] };
      }
      if (sql.includes('SELECT ab.id, ab.borrador_id')) return { rows: [{ id: params[0] }] };
      if (sql.includes('SELECT bs.actividad_id')) return { rows: [] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  return { commands, writes, services, logs };
}

test('importa de forma atómica altas y ediciones usando las reglas de pernocta', async (t) => {
  const { commands, writes, services, logs } = mockImport(t);
  const result = await service.importarCsv(
    Buffer.from('Z99999Z;21/06/2026;AC;Sí\nA00001B;22/06/2026;EX;No'),
    5, 8, { id: 4 }, 'GRS1'
  );
  assert.deepEqual(result, { creadas: 1, editadas: 1, total: 2, devengos: { pending: true } });
  const edit = writes.find((item) => item.kind === 'update' && item.params[7] === 11);
  const insert = writes.find((item) => item.kind === 'insert');
  assert.equal(edit.params[3], 99999);
  assert.equal(edit.params[4], 'Mantener');
  assert.equal(edit.params[9], 3);
  assert.equal(insert.params[6], 99999);
  assert.deepEqual(services.map((params) => params[2]), [[21], [22]]);
  assert.deepEqual(logs.map((params) => params[4]), ['BORRADOR_EDITAR', 'BORRADOR_CREAR']);
  const periodLockIndex = commands.findIndex((sql) => sql.includes('pg_advisory_xact_lock'));
  const rowLockIndex = commands.findIndex((sql) => sql.includes('SELECT * FROM asignaciones_borradores WHERE id') && sql.includes('FOR UPDATE'));
  assert.ok(periodLockIndex >= 0 && periodLockIndex < rowLockIndex);
  assert.ok(commands.some((sql) => sql.includes('devengos_pendientes = true')));
  assert.equal(commands.at(-1), 'COMMIT');
});

test('comunica filas procesadas antes del commit y reinicia el progreso en un reintento', async (t) => {
  const { commands } = mockImport(t, { deadlockOnce: true });
  const progresos = [];
  const result = await service.importarCsv(
    Buffer.from('Z99999Z;21/06/2026;AC;No\nA00001B;22/06/2026;EX;No'),
    5, 8, { id: 4 }, 'GRS1',
    (progress) => progresos.push({ ...progress, commit: commands.includes('COMMIT') })
  );
  assert.equal(result.total, 2);
  assert.deepEqual(progresos.map((p) => p.procesadas), [0, 1, 0, 1, 2]);
  assert.ok(progresos.every((p) => p.total === 2 && !p.commit));
  assert.ok(commands.includes('ROLLBACK'));
  assert.equal(commands.at(-1), 'COMMIT');
});

test('el controlador transmite progreso y solo confirma al terminar la operación', async (t) => {
  const sent = [];
  const response = {
    headersSent: false,
    setHeader() {},
    flushHeaders() { this.headersSent = true; },
    write(line) { sent.push(JSON.parse(line)); },
    end() { this.writableEnded = true; },
  };
  t.mock.method(service, 'importarCsv', async (_buffer, _cuadrante, _borrador, _user, _ars, onProgress) => {
    onProgress({ procesadas: 0, total: 2 });
    onProgress({ procesadas: 1, total: 2 });
    assert.equal(sent.some((event) => event.tipo === 'resultado'), false);
    onProgress({ procesadas: 2, total: 2 });
    return { creadas: 1, editadas: 1, total: 2 };
  });
  await controller.importarCsv({
    get: () => 'application/x-ndjson',
    file: { originalname: 'asignaciones.csv', buffer: Buffer.from('test') },
    body: { cuadrante_id: 5, borrador_id: 8 }, user: { id: 4 }, arsId: 'GRS1',
  }, response, (error) => { throw error; });
  assert.deepEqual(sent.map((event) => event.tipo), ['progreso', 'progreso', 'progreso', 'resultado']);
  assert.equal(sent.at(-1).ok, true);
  assert.equal(response.writableEnded, true);
});

test('la importación mantiene la respuesta JSON para clientes sin progreso', async (t) => {
  let callback;
  let body;
  t.mock.method(service, 'importarCsv', async (_buffer, _cuadrante, _borrador, _user, _ars, onProgress) => {
    callback = onProgress;
    return { creadas: 1, editadas: 0, total: 1 };
  });
  await controller.importarCsv({
    get: () => 'application/json',
    file: { originalname: 'asignaciones.csv', buffer: Buffer.from('test') },
    body: {}, user: {}, arsId: 'GRS1',
  }, { json: (result) => { body = result; } }, (error) => { throw error; });
  assert.equal(callback, undefined);
  assert.deepEqual(body, { ok: true, creadas: 1, editadas: 0, total: 1 });
});

test('el controlador transmite los errores sin enviar una confirmación de éxito', async (t) => {
  const sent = [];
  const response = {
    headersSent: false,
    setHeader() {},
    flushHeaders() { this.headersSent = true; },
    write(line) { sent.push(JSON.parse(line)); },
    end() { this.writableEnded = true; },
  };
  const ApiError = require('../src/utils/ApiError');
  t.mock.method(console, 'error', () => {});
  t.mock.method(service, 'importarCsv', async (_buffer, _cuadrante, _borrador, _user, _ars, onProgress) => {
    onProgress({ procesadas: 1, total: 2 });
    throw new ApiError(400, 'Error al importar', { errores: [{ fila: 2, error: 'fecha inválida' }] });
  });
  await controller.importarCsv({
    get: () => 'application/x-ndjson',
    file: { originalname: 'asignaciones.csv', buffer: Buffer.from('test') },
    body: {}, user: {}, arsId: 'GRS1',
  }, response, (error) => { throw error; });
  assert.deepEqual(sent.map((event) => event.tipo), ['progreso', 'error']);
  assert.equal(sent[1].details.errores[0].fila, 2);
});

test('el progreso llega por HTTP antes de finalizar incluso con compresión habilitada', async (t) => {
  const express = require('express');
  const compression = require('compression');
  const { once } = require('node:events');
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  t.mock.method(service, 'importarCsv', async (_buffer, _cuadrante, _borrador, _user, _ars, onProgress) => {
    onProgress({ procesadas: 1, total: 2 });
    await pending;
    return { creadas: 2, editadas: 0, total: 2 };
  });
  const app = express();
  app.use(compression());
  app.post('/importar', (req, res, next) => {
    req.file = { originalname: 'asignaciones.csv', buffer: Buffer.from('test') };
    req.body = {};
    controller.importarCsv(req, res, next);
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { release(); server.close(resolve); }));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/importar`, {
      method: 'POST', headers: { Accept: 'application/x-ndjson' }, signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.headers.get('x-accel-buffering'), 'no');
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.equal(JSON.parse(Buffer.from(first.value).toString()).procesadas, 1);
    release();
    const second = await reader.read();
    assert.equal(JSON.parse(Buffer.from(second.value).toString()).tipo, 'resultado');
    assert.equal((await reader.read()).done, true);
  } finally {
    release();
  }
});

test('el lector procesa eventos fragmentados y distingue errores de desconexiones', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones.js'), 'utf8');
  const start = source.indexOf('  function errorImportacion(result)');
  const end = source.indexOf('  app.setupAsignacionesEventListeners', start);
  assert.ok(start >= 0 && end > start);
  const read = vm.runInNewContext(`(function () { ${source.slice(start, end)} return leerImportacionCsv; })()`, {
    TextDecoder, Number, JSON, Error,
  });
  const response = (text, cuts) => {
    const bytes = Buffer.from(text);
    const chunks = [];
    let offset = 0;
    for (const cut of cuts) {
      chunks.push(bytes.subarray(offset, cut));
      offset = cut;
    }
    chunks.push(bytes.subarray(offset));
    return {
      ok: true,
      headers: { get: () => 'application/x-ndjson; charset=utf-8' },
      body: { getReader: () => ({
        async read() { return chunks.length ? { value: chunks.shift(), done: false } : { done: true }; },
      }) },
    };
  };
  const eventos = [];
  const payload = '{"tipo":"progreso","procesadas":1,"total":2}\n' +
    '{"tipo":"resultado","ok":true,"creadas":1,"editadas":1}\n';
  const result = await read(response(payload, [1, 25, 50]), (p, total) => eventos.push([p, total]));
  assert.deepEqual(eventos, [[1, 2]]);
  assert.equal(result.ok, true);
  const error = '{"tipo":"error","message":"Error","details":{"errores":[{"fila":2,"error":"fecha inválida"}]}}\n';
  const offset = Buffer.from(error).indexOf(Buffer.from('á')) + 1;
  await assert.rejects(read(response(error, [offset]), () => {}), (err) =>
    err.importacionRechazada && /Fila 2: fecha inválida/.test(err.message));
  await assert.rejects(read(response('{"tipo":"progreso","procesadas":1,"total":2}\n', []), () => {}),
    /antes de confirmar/);
  const jsonError = (status) => ({
    ok: false, status, headers: { get: () => 'application/json' },
    json: async () => ({ ok: false, message: 'Error del servidor' }),
  });
  await assert.rejects(read(jsonError(400), () => {}), (err) => err.importacionRechazada === true);
  await assert.rejects(read(jsonError(502), () => {}), (err) => !err.importacionRechazada);
});

test('el modal refleja el progreso real y evita cerrarse antes de confirmar', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones.js'), 'utf8');
  const helpersStart = source.indexOf('  function errorImportacion(result)');
  const helpersEnd = source.indexOf('  app.setupAsignacionesEventListeners', helpersStart);
  const start = source.indexOf("      let importarBtn = document.getElementById('btnAsigImportar');", helpersEnd);
  const end = source.indexOf("      if (reloadBtn && reloadBtn.dataset.bound", start);
  assert.ok(helpersStart >= 0 && helpersEnd > helpersStart && start > helpersEnd && end > start);
  function element() {
    const classes = new Set();
    return {
      dataset: {}, disabled: false, textContent: '', style: {}, listeners: {},
      classList: { add: (value) => classes.add(value), remove: (value) => classes.delete(value) },
      setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; },
      addEventListener(name, fn) { this.listeners[name] = fn; },
    };
  }
  const ids = [
    'btnAsigImportar', 'asigImportarModal', 'asigImportarFichero', 'asigImportarErrores',
    'btnRunAsigImportar', 'asigImportarProgreso', 'asigImportarProgresoTexto',
    'asigImportarProgresoBarra', 'btnCancelarAsigImportar', 'btnCerrarAsigImportar',
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, element()]));
  const bar = element();
  elements.asigImportarProgresoBarra.querySelector = () => bar;
  elements.asigImportarFichero.files = [{ name: 'test.csv' }];
  const app = {
    asignacionesState: { cuadranteSeleccionado: { id: 5 } },
    loadAsignacionesCuadrante: async () => {},
  };
  const _ = { getSelectedBorradorId: () => 8, headers: () => ({}), showAlert() {} };
  const document = { getElementById: (id) => elements[id] || null };
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  let part = 0;
  const body = { getReader: () => ({
    async read() {
      part++;
      if (part === 1) return { value: Buffer.from('{"tipo":"progreso","procesadas":1,"total":2}\n'), done: false };
      if (part === 2) {
        await wait;
        return { value: Buffer.from('{"tipo":"resultado","ok":true,"creadas":1,"editadas":1}\n'), done: false };
      }
      return { done: true };
    },
  }) };
  let hidden = false;
  const context = {
    app, _, document, TextDecoder, Number, JSON, Error,
    guardReadOnlyAction: () => false,
    FormData: class { append() {} },
    fetch: async (_url, options) => {
      assert.equal(options.headers.Accept, 'application/x-ndjson');
      return { ok: true, headers: { get: () => 'application/x-ndjson' }, body };
    },
    bootstrap: { Modal: { getOrCreateInstance: () => ({ show() {}, hide() { hidden = true; } }) } },
    window: { setTimeout: (callback) => callback() },
  };
  vm.runInNewContext(`(function () { ${source.slice(helpersStart, helpersEnd)} ${source.slice(start, end)} })()`, context);
  const running = elements.btnRunAsigImportar.listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bar.style.width, '50%');
  assert.match(elements.asigImportarProgresoTexto.textContent, /1 de 2.*pendientes/);
  assert.equal(elements.btnCancelarAsigImportar.disabled, true);
  let prevented = false;
  elements.asigImportarModal.listeners['hide.bs.modal']({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  release();
  await running;
  assert.equal(bar.style.width, '100%');
  assert.equal(elements.asigImportarProgresoTexto.textContent, 'Importación confirmada.');
  assert.equal(elements.btnCancelarAsigImportar.disabled, false);
  assert.equal(hidden, true);
});

test('no importa en otro borrador cuando existe uno canónico', async (t) => {
  const { commands, writes } = mockImport(t, { canonico: { id: 9, estado: 'validado' } });
  await assert.rejects(
    service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No'), 5, 8, { id: 4 }, 'GRS1'),
    /solo de consulta/
  );
  assert.equal(writes.length, 0);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('rechaza el fichero completo si un TIP o una fecha no son válidos', async (t) => {
  const { commands, writes } = mockImport(t, { agentes: [{ id: 11, tip: 'Z99999Z' }] });
  await assert.rejects(
    service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No\nX12345X;23/06/2026;AC;No'), 5, 8, { id: 4 }, 'GRS1'),
    (error) => error.details.errores[0].fila === 2 && /TIP.*fecha fuera/.test(error.details.errores[0].error)
  );
  assert.equal(writes.length, 0);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('rechaza actividades ambiguas y turnos no disponibles antes de escribir', async (t) => {
  const { commands, writes } = mockImport(t, {
    actividades: [
      { id_actividad: 21, codigo: 'AC', disponible: 'Normal' },
      { id_actividad: 23, codigo: 'AC', disponible: 'Normal' },
      { id_actividad: 22, codigo: 'EX', disponible: 'Pernocta' },
    ],
    turnos: [{ id_turno: 1 }],
  });
  await assert.rejects(
    service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No\nA00001B;22/06/2026;EX;No'), 5, 8, { id: 4 }, 'GRS1'),
    (error) => error.details.errores.length === 2 &&
      /ambiguo/.test(error.details.errores[0].error) &&
      /turno requerido/.test(error.details.errores[1].error)
  );
  assert.equal(writes.length, 0);
  assert.equal(commands.at(-1), 'ROLLBACK');
});

test('rechaza un cuadrante inexistente o un borrador de otro periodo', async (t) => {
  for (const options of [{ cuadrantes: [] }, { borrador: { mes: 5 } }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const { commands, writes } = mockImport(t, options);
      await assert.rejects(service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No'), 5, 8, { id: 4 }, 'GRS1'));
      assert.equal(writes.length, 0);
      assert.equal(commands.at(-1), 'ROLLBACK');
    });
  }
});

test('revierte todas las escrituras si falla una fila posterior o hay conflicto', async (t) => {
  for (const options of [{ failSecondService: true }, { conflictOnInsert: true }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const { commands, writes } = mockImport(t, options);
      await assert.rejects(
        service.importarCsv(Buffer.from('Z99999Z;21/06/2026;AC;No\nA00001B;22/06/2026;EX;No'), 5, 8, { id: 4 }, 'GRS1'),
        (error) => options.conflictOnInsert ? error.statusCode === 409 : /fallo de escritura/.test(error.message)
      );
      assert.ok(writes.some((write) => write.kind === 'update'));
      assert.equal(commands.at(-1), 'ROLLBACK');
      assert.ok(!commands.includes('COMMIT'));
    });
  }
});
