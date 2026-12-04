const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DateTime, Settings } = require('luxon');

function cargarTraspaso(api, fetchImpl) {
  const elements = {};
  const ids = [
    'planifTraspasarProgressBar', 'planifTraspasarProgressText',
    'planifTraspasarProgressTotal', 'planifTraspasarCopiadas',
    'planifTraspasarReemplazos', 'planifTraspasarErrores',
    'planifTraspasarOmitidas', 'planifTraspasarSobrescribir',
    'planifTraspasarLog', 'planifTraspasarResultado',
    'planifTraspasarConfirmPanel', 'planifTraspasarProgressPanel',
    'planifTraspasarConfirmBtn', 'planifTraspasarCancelBtn',
    'planifVistaFechaInicio', 'planifVistaFechaFin',
  ];
  ids.forEach((id) => {
    elements[id] = {
      style: {}, dataset: {}, childNodes: [],
      classList: { add() {}, remove() {} },
      setAttribute() {},
      appendChild(child) { this.childNodes.push(child); },
    };
  });
  elements.planifTraspasarProgressBar.parentElement = { style: {} };
  const document = {
    getElementById: (id) => elements[id] || null,
    querySelector: () => ({ value: '4' }),
    createElement: () => ({}),
  };
  const app = { planificacionApi: api, getHeaders: () => ({}) };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testHooks = { state, getVisibleRange, syncVistaFechaControls, cargarCuadrantesActivos, confirmarTraspasoCuadrante, resetTraspasoProgressUi, obtenerCeldasFiltradasTraspaso, setTable: function(t) { _planifTabulator = t; } }; })();'
  );
  vm.runInNewContext(source, { window: { GRS1Dashboard: app, luxon: { DateTime } }, document, fetch: fetchImpl }, { filename });
  app.testHooks.state.activeVersionId = 1;
  app.testHooks.setTable(tabla([{ agente_id: 1, 'd_2026-08-03': 21 }], ['d_2026-08-03']));
  return { elements, hooks: app.testHooks };
}

test('el rango del grid incluye ambos extremos aunque cambie la hora y la zona local', () => {
  const previousZone = Settings.defaultZone;
  try {
    const app = {};
    const builderFile = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion-grid-data.js');
    vm.runInNewContext(fs.readFileSync(builderFile, 'utf8'), { window: { GRS1Dashboard: app } });
    const builder = app.createPlanificacionGridBuilders({
      getFestivosSet: () => new Set(),
      getCuadrantesPorFecha: () => new Map(),
      escapeHtml: (text) => text,
    });
    for (const zone of ['Europe/Madrid', 'America/New_York']) {
      Settings.defaultZone = zone;
      const ui = cargarTraspaso({});
      ui.hooks.state.activePlan = { fecha_inicio: '2027-01-04', fecha_fin: '2027-04-03' };
      ui.elements.planifVistaFechaInicio.value = '2027-01-04';
      ui.elements.planifVistaFechaFin.value = '2027-04-03';
      ui.hooks.syncVistaFechaControls();
      const range = ui.hooks.getVisibleRange();
      const dias = Math.floor(range.end.diff(range.start, 'days').days) + 1;
      assert.equal(range.start.toISODate(), '2027-01-04');
      assert.equal(range.end.toISODate(), '2027-04-03');
      assert.equal(dias, 90);
      const fechas = Array.from({ length: dias }, (_, i) => range.start.plus({ days: i }));
      const columns = builder.buildMonthGroupColumns(fechas).flatMap((month) => month.columns);
      assert.equal(columns.length, 90);
      assert.equal(columns[columns.length - 1].field, 'd_2027-04-03');

      ui.elements.planifVistaFechaInicio.value = '2027-04-03';
      ui.hooks.syncVistaFechaControls();
      assert.equal(ui.hooks.getVisibleRange().start.toISODate(), '2027-04-03');
    }
  } finally {
    Settings.defaultZone = previousZone;
  }
});

test('asocia a cada fecha los nombres de todos sus cuadrantes activos', async () => {
  let data = [
    { id: 1, nombre: 'Enero', estado: 'activo', fechas: ['2026-01-03', '2026-01-04'] },
    { id: 2, nombre: 'Febrero', estado: 'activo', fechas: ['2026-01-04'] },
    { id: 3, nombre: 'Inactivo', estado: 'cerrado', fechas: ['2026-01-03'] },
  ];
  const ui = cargarTraspaso({}, async () => ({ ok: true, json: async () => ({ data }) }));
  await ui.hooks.cargarCuadrantesActivos();
  assert.deepEqual(Array.from(ui.hooks.state.cuadrantesPorFecha.get('2026-01-03')), ['Enero']);
  assert.deepEqual(Array.from(ui.hooks.state.cuadrantesPorFecha.get('2026-01-04')), ['Enero', 'Febrero']);
  data = [];
  await ui.hooks.cargarCuadrantesActivos();
  assert.equal(ui.hooks.state.cuadrantesPorFecha.size, 0);
});

function tabla(rows, fields, hidden = []) {
  return {
    getRows(mode) {
      assert.equal(mode, 'active');
      return rows.map((data) => ({ getData: () => data }));
    },
    getColumns(structured) {
      assert.equal(structured, undefined);
      return fields.map((field) => ({ getField: () => field, isVisible: () => !hidden.includes(field) }));
    },
  };
}

test('oculta la barra al terminar y la restablece para otro traspaso', async () => {
  let elements;
  const api = {
    async traspasarCuadrantePrepare() { return { total: 1, total_version: 1 }; },
    async traspasarCuadranteChunk() {
      assert.equal(elements.planifTraspasarProgressBar.parentElement.style.display, '');
      return { procesadas: 1, copiadas: 1, reemplazadas: 0, errores: 0 };
    },
  };
  const ui = cargarTraspaso(api);
  elements = ui.elements;
  await ui.hooks.confirmarTraspasoCuadrante();

  assert.equal(elements.planifTraspasarProgressBar.parentElement.style.display, 'none');
  assert.match(elements.planifTraspasarResultado.textContent, /Copiadas: 1/);
  assert.ok(elements.planifTraspasarLog.childNodes.length);
  ui.hooks.resetTraspasoProgressUi();
  assert.equal(elements.planifTraspasarProgressBar.parentElement.style.display, '');
  assert.equal(elements.planifTraspasarProgressBar.style.width, '0%');
});

test('oculta la barra sin filas y conserva el progreso ante un fallo', async () => {
  const empty = cargarTraspaso({
    async traspasarCuadrantePrepare() { return { total: 0 }; },
  });
  await empty.hooks.confirmarTraspasoCuadrante();
  assert.equal(empty.elements.planifTraspasarProgressBar.parentElement.style.display, 'none');
  assert.match(empty.elements.planifTraspasarResultado.textContent, /No hay filas/);

  const failed = cargarTraspaso({
    async traspasarCuadrantePrepare() { return { total: 1, total_version: 1 }; },
    async traspasarCuadranteChunk() { throw new Error('fallo de prueba'); },
  });
  await failed.hooks.confirmarTraspasoCuadrante();
  assert.equal(failed.elements.planifTraspasarProgressBar.parentElement.style.display, '');
  assert.match(failed.elements.planifTraspasarResultado.textContent, /fallo de prueba/);
});

test('usa todas las filas activas y columnas visibles, no el viewport, y nunca envía selección vacía', async () => {
    let llamadas = 0;
    const ui = cargarTraspaso({ async traspasarCuadrantePrepare() { llamadas++; return { total: 0 }; } });
    const grid = tabla([
      { agente_id: 1, 'd_2026-08-03': 2, 'd_2026-08-04': 3, 'd_2026-08-05': null },
      { agente_id: 2, 'd_2026-08-03': 4, 'd_2026-08-04': 5, 'd_2026-08-05': 6 },
    ], ['tip', 'd_2026-08-03', 'd_2026-08-04', 'd_2026-08-05'], ['d_2026-08-04']);
    const celdas = ui.hooks.obtenerCeldasFiltradasTraspaso(grid);
    assert.deepEqual(JSON.parse(JSON.stringify(celdas)), [
      { agente_id: 1, fecha: '2026-08-03' },
      { agente_id: 2, fecha: '2026-08-03' },
      { agente_id: 2, fecha: '2026-08-05' },
    ]);
    ui.hooks.setTable(tabla([], ['d_2026-08-03']));
    await ui.hooks.confirmarTraspasoCuadrante();
    assert.equal(llamadas, 0);
  });

test('cada lote conserva exactamente sus celdas y la opción de sobrescritura', async () => {
    const prepares = [], chunks = [];
    const ui = cargarTraspaso({
      async traspasarCuadrantePrepare(version, cuadrante, celdas, sobrescribir) {
        prepares.push({ version, cuadrante, celdas, sobrescribir });
        return { total: celdas.length, total_version: celdas.length };
      },
      async traspasarCuadranteChunk(version, cuadrante, offset, limit, celdas, sobrescribir) {
        chunks.push({ version, cuadrante, offset, limit, celdas, sobrescribir });
        return { procesadas: celdas.length, copiadas: 0, omitidas_existentes: celdas.length };
      },
    });
    ui.elements.planifTraspasarSobrescribir.checked = true;
    ui.hooks.setTable(tabla(Array.from({ length: 1001 }, (_, i) => ({ agente_id: i + 1, 'd_2026-08-03': 1 })), ['d_2026-08-03']));
    await ui.hooks.confirmarTraspasoCuadrante();
    assert.deepEqual(chunks.map((x) => x.celdas.length), [1000, 1]);
    assert.ok(chunks.every((x, i) => x.offset === 0 && x.sobrescribir && x.celdas === prepares[i].celdas));
    assert.match(ui.elements.planifTraspasarResultado.textContent, /existentes omitidas: 1001/);
  });
