const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const echarts = require('echarts');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones.service');
const controller = require('../src/controllers/asignaciones.controller');

function mockDatabase(t, selected = { id: 8, anio: 2026, mes: 2, propietario_id: 4 }) {
  const calls = [];
  const client = {
    release() {},
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [selected] };
      if (sql.includes('FROM cuadrantes_planificacion cp') && sql.includes('tiene_canonico')) return { rows: [
        { id: 1, mes: 1, nombre: 'Enero', tiene_canonico: true, tiene_definitivo: true },
        { id: 2, mes: 2, nombre: 'Febrero', tiene_canonico: false, tiene_definitivo: false },
        { id: 3, mes: 3, nombre: 'Marzo', tiene_canonico: false, tiene_definitivo: true },
        { id: 4, mes: 1, nombre: 'Enero adicional', tiene_canonico: true, tiene_definitivo: true },
        { id: 5, mes: 9, nombre: 'Septiembre', tiene_canonico: false, tiene_definitivo: false },
      ] };
      if (sql.includes('SELECT DISTINCT ON (b.mes)')) {
        return { rows: [{ id: 7, mes: 1 }, { id: 15, mes: 2 }, { id: 90, mes: 9 }] };
      }
      if (sql.includes('JOIN cuadrantes_planificacion_dias')) return { rows: [
        { mes: 1, agente_id: 5, fecha: '2025-12-31', actividad_id: 21 },
      ] };
      throw new Error('Consulta inesperada: ' + sql);
    },
  };
  t.mock.method(db, 'connect', async () => client);
  return calls;
}

test('elige un borrador por periodo, conservando el seleccionado y el reciente sin canónico', async (t) => {
  const calls = mockDatabase(t);
  const result = await service.getPernoctasDashboard(2026, 2, 8, 'borrador', { id: 4 }, 'GRS1');
  assert.deepEqual(result.cuadrantes.map((item) => item.tiene_borrador), [true, true, false, true, true]);
  assert.deepEqual(result.cuadrantes.map((item) => item.borrador && item.borrador.id), [7, 8, null, 7, 90]);
  const query = calls.find((call) => call.sql.includes('JOIN cuadrantes_planificacion_dias'));
  assert.deepEqual(query.params, ['GRS1', [1, 2, 4, 5], [7, 8, 90]]);
  const borradores = calls.find((call) => call.sql.includes('SELECT DISTINCT ON (b.mes)'));
  assert.deepEqual(borradores.params, ['GRS1', 2026, 4]);
  assert.match(borradores.sql, /b\.estado <> 'archivado'/);
  assert.match(borradores.sql, /b\.propietario_id = \$3 OR b\.estado = 'validado'/);
  assert.match(borradores.sql, /ORDER BY b\.mes, \(b\.estado IN \('validado', 'modificado'\)\) DESC,\s+b\.updated_at DESC NULLS LAST, b\.id DESC/);
  assert.match(query.sql, /asig\.mes = cp\.mes_referencia/);
  assert.match(query.sql, /asig\.fecha = d\.fecha/);
  assert.match(query.sql, /asig\.turno_id = 99999/);
  assert.match(query.sql, /p\.descripcion AS peloton_nombre/);
  assert.match(query.sql, /p\.color AS peloton_color/);
  assert.match(query.sql, /LEFT JOIN agentes_peloton p ON p\.id_peloton = ag\.peloton_id/);
});

test('definitivo usa los días del cuadrante incluso si pertenecen a otro periodo', async (t) => {
  const calls = mockDatabase(t);
  await service.getPernoctasDashboard(2026, 2, null, 'definitivo', { id: 4 }, 'GRS1');
  const query = calls.find((call) => call.sql.includes('JOIN cuadrantes_planificacion_dias'));
  assert.deepEqual(query.params, ['GRS1', [1, 2, 3, 4, 5]]);
  assert.match(query.sql, /asig\.fecha = d\.fecha/);
  assert.doesNotMatch(query.sql, /asig\.mes = cp\.mes_referencia/);
});

test('rechaza borradores que no corresponden al periodo', async (t) => {
  mockDatabase(t, { id: 8, anio: 2026, mes: 1, propietario_id: 4 });
  await assert.rejects(service.getPernoctasDashboard(2026, 2, 8, 'borrador', { id: 4 }, 'GRS1'),
    /no corresponde al período/);
});

test('rechaza usar un borrador archivado seleccionado', async (t) => {
  mockDatabase(t, { id: 8, anio: 2026, mes: 2, propietario_id: 4, estado: 'archivado' });
  await assert.rejects(
    service.getPernoctasDashboard(2026, 2, 8, 'borrador', { id: 4 }, 'GRS1'),
    /borrador archivado/
  );
});

test('sin borrador seleccionado usa un borrador por periodo', async (t) => {
  const calls = mockDatabase(t);
  const result = await service.getPernoctasDashboard(2026, 1, null, 'borrador', { id: 4 }, 'GRS1');
  assert.deepEqual(result.cuadrantes.map((item) => item.borrador && item.borrador.id), [7, 15, null, 7, 90]);
  assert.equal(calls.filter((call) => call.sql.includes('SELECT * FROM asignaciones_borradores WHERE id')).length, 0);
});

test('cambiar la selección solo reemplaza la versión del mes elegido', async (t) => {
  const calls = mockDatabase(t);
  const user = { id: 4, permisos: ['asignaciones:leer'] };
  await service.getPernoctasDashboard(2026, 2, 8, 'borrador', user, 'GRS1');
  await service.getPernoctasDashboard(2026, 1, null, 'borrador', user, 'GRS1');
  const queries = calls.filter((call) => call.sql.includes('JOIN cuadrantes_planificacion_dias'));
  assert.deepEqual(queries[0].params[2], [7, 8, 90]);
  assert.deepEqual(queries[1].params[2], [7, 15, 90]);
  const borradores = calls.find((call) => call.sql.includes('SELECT DISTINCT ON (b.mes)'));
  assert.deepEqual(borradores.params, ['GRS1', 2026]);
  assert.doesNotMatch(borradores.sql, /b\.propietario_id = \$3/);
});

test('el controlador rechaza filtros de pernoctas inválidos', async () => {
  let error;
  await controller.getPernoctasDashboard({
    query: { anio: '2026', mes: '13', source: 'definitivo' },
  }, {}, (value) => { error = value; });
  assert.equal(error.statusCode, 400);
});

test('el detalle compartido conserva pelotón, servicios y exportación', () => {
  const elements = {};
  for (const id of ['dashActividadAgentsTitle', 'dashActividadAgentsInfo', 'dashActividadAgentsEmpty',
    'dashActividadAgentsTable', 'dashActividadAgentsExportBtn']) {
    elements[id] = {
      style: {}, dataset: {}, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
    };
  }
  let table;
  const app = { globalState: { activeArsId: 'GRS1' }, escapeHtml: String };
  const window = {
    GRS1Dashboard: app, addEventListener() {},
    Tabulator: function (_element, options) {
      table = this;
      this.options = options;
      this.setData = (rows) => { this.rows = rows; };
      this.redraw = () => {};
      this.download = (...args) => { this.downloadArgs = args; };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-utils.js'), 'utf8'), { window });
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-layout.js');
  const source = fs.readFileSync(filename, 'utf8').replace(/\}\)\(\);\s*$/,
    'app.testBuildDetails = buildDashboardAgentDetailRows; app.testRenderDetails = renderDashboardActividadDetalleSelection; })();');
  vm.runInNewContext(source, {
    window, URLSearchParams, console,
    document: { getElementById: (id) => elements[id] || null },
  }, { filename });
  const rows = app.testBuildDetails([
    { id: 44, agente_id: 10, agente_nombre: 'Sara', peloton_nombre: '2ª Compañía',
      color_peloton: '#123456', fecha: '2026-01-01' },
  ], new Map(), { includeAgentsWithoutServices: true });
  app.testRenderDetails({ label: 'Selección', rows }, { periodoLabel: 'Enero 2026' });
  assert.equal(table.rows[0].peloton, '2ª Compañía');
  assert.equal(table.rows[0].pelotonColor, '#123456');
  assert.equal(table.rows[0].diasLabel, '01/01');
  assert.equal(table.rows[0].serviciosLabel, '');
  assert.deepEqual(Array.from(table.options.columns, (column) => column.field),
    ['tip', 'nombre', 'peloton', 'empleo', 'serviciosLabel', 'diasLabel']);
  elements.dashActividadAgentsExportBtn.listeners.click();
  assert.equal(table.downloadArgs[0], 'xlsx');
});

test('no disponibles agrupa por grupo e hijos, cuenta agentes únicos y mantiene la selección', async () => {
  const elements = {};
  for (const id of [
    'chartGrupoNivel3Stack', 'chartGrupoNivel3StackPlaceholder', 'chartGrupoNivel3StackLoading',
    'dashActividadAgentsTitle', 'dashActividadAgentsInfo', 'dashActividadAgentsEmpty',
    'dashActividadAgentsTable', 'dashActividadAgentsExportBtn',
  ]) elements[id] = {
    style: {}, dataset: {}, addEventListener() {},
  };
  let chart;
  let table;
  const app = { globalState: { activeArsId: 'GRS1' }, escapeHtml: String };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-layout.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testSetTemporalContext = function (contexto) { loadDashboardTemporalContext = async function () { return contexto; }; }; app.testEmpleos = buildDashboardEmpleosMetaMap; })();'
  );
  const window = {
    GRS1Dashboard: app,
    addEventListener() {},
    Tabulator: function () {
      table = this;
      this.setData = (rows) => { this.rows = rows; };
      this.redraw = () => {};
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-utils.js'), 'utf8'), { window });
  vm.runInNewContext(source, {
    window, URLSearchParams, console,
    document: { getElementById: (id) => elements[id] || null },
    echarts: { init: () => {
      chart = {
        setOption(option) { this.option = option; },
        off() {},
        on(_name, handler) { this.click = handler; },
        dispatchAction() {},
        dispose() {},
      };
      return chart;
    } },
  }, { filename });

  app.testSetTemporalContext({
    rows: [
      { id: 1, agente_id: 1, agente_nombre: 'Ana', fecha: '2026-02-01' },
      { id: 2, agente_id: 2, agente_nombre: 'Luis', fecha: '2026-02-01' },
      { id: 3, agente_id: 1, agente_nombre: 'Ana', fecha: '2026-02-02' },
    ],
    servicios: [
      { asignacion_id: 1, actividad_id: 11 },
      { asignacion_id: 1, actividad_id: 11 },
      { asignacion_id: 1, actividad_id: 12 },
      { asignacion_id: 2, actividad_id: 11 },
      { asignacion_id: 2, actividad_id: 13 },
      { asignacion_id: 3, actividad_id: 12 },
      { asignacion_id: 1, actividad_id: 14 },
      { asignacion_id: 1, actividad_id: 15 },
      { asignacion_id: 1, actividad_id: 16 },
    ],
    servicioKeyField: 'asignacion_id',
    metaData: { actividades: [
      { id_actividad: 11, nombre: 'Baja', nivel_grupo_orden: 3, grupo_id: 1, grupo_nombre: 'Salud', grupo_color: '#ff0000' },
      { id_actividad: 12, nombre: 'Permiso', nivel_grupo_orden: 3, grupo_id: 2, grupo_nombre: 'Ausencias', grupo_color: '#0000ff' },
      { id_actividad: 13, nombre: 'Baja', nivel_grupo_orden: 3, grupo_id: 2, grupo_nombre: 'Ausencias', grupo_color: '#0000ff' },
      { id_actividad: 14, nombre: 'Disponible', nivel_grupo_orden: 2, grupo_nombre: 'Otros' },
      { id_actividad: 15, nombre: 'Otra baja', nivel_grupo_orden: 3, grupo_id: 1, grupo_nombre: 'Salud', grupo_color: '#ff0000' },
      { id_actividad: 16, nombre: 'Hijo actividad', nivel_grupo_orden: 4, grupo_nivel3_id: 1, grupo_id: 3, grupo_nombre: 'Hijo', grupo_color: '#00ff00' },
    ] },
    empleosMetaById: app.testEmpleos({ empleos: [] }),
  });

  await app.refreshDashboardGrupoNivel3Stack(null, 2026, 2);
  const series = chart.option.series;
  assert.equal(series.length, 3);
  assert.ok(series.every((item) => item.type === 'bar' && item.stack === 'no-disponibles'));
  const salud = series.find((item) => item.name === 'Salud');
  const ausencia = series.find((item) => item.name === 'Ausencias');
  const hijo = series.find((item) => item.name === 'Hijo');
  assert.deepEqual(Array.from(salud.data, (item) => item.value), [2, 0]);
  assert.deepEqual(Array.from(ausencia.data, (item) => item.value), [2, 1]);
  assert.deepEqual(Array.from(hijo.data, (item) => item.value), [1, 0]);
  assert.equal(salud.itemStyle.color, '#ff0000');
  assert.equal(ausencia.itemStyle.color, '#0000ff');
  assert.equal(hijo.itemStyle.color, '#00ff00');
  const tooltip = chart.option.tooltip.formatter([
    { dataIndex: 0, value: 2, seriesName: ausencia.name, data: ausencia.data[0], marker: '' },
  ]);
  assert.match(tooltip, /Ausencias: <b>2<\/b>/);

  const rendered = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1200, height: 300 });
  rendered.setOption(chart.option);
  assert.match(rendered.renderToSVGString(), /Ausencias/);
  rendered.dispose();

  chart.click({ seriesIndex: series.indexOf(ausencia), dataIndex: 0, data: ausencia.data[0] });
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].nombre, 'Ana');
  assert.match(elements.dashActividadAgentsInfo.textContent, /Ausencias/);
  await app.refreshDashboardGrupoNivel3Stack(null, 2026, 2);
  const selected = chart.option.series.find((item) => item.name === 'Ausencias');
  assert.equal(selected.data[0].itemStyle.borderWidth, 2);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].nombre, 'Ana');
});

test('la matriz conserva el marco solo en la última celda seleccionada', async () => {
  const elements = {};
  for (const id of [
    'chartMatrix', 'chartMatrixPlaceholder', 'chartMatrixLoading',
    'chartGrupoNivel3Stack', 'chartGrupoNivel3StackPlaceholder', 'chartGrupoNivel3StackLoading',
    'chartEmpleo', 'chartPeloton',
    'dashActividadAgentsTitle', 'dashActividadAgentsInfo', 'dashActividadAgentsEmpty',
    'dashActividadAgentsTable', 'dashActividadAgentsExportBtn',
  ]) elements[id] = { style: {}, dataset: {}, addEventListener() {} };
  let chart;
  let table;
  const app = { globalState: { activeArsId: 'GRS1' }, escapeHtml: String };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-layout.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testSetTemporalContext = function (contexto) { loadDashboardTemporalContext = async function () { return contexto; }; }; app.testEmpleos = buildDashboardEmpleosMetaMap; })();'
  );
  const window = {
    GRS1Dashboard: app,
    addEventListener() {},
    Tabulator: function () {
      table = this;
      this.setData = (rows) => { this.rows = rows; };
      this.redraw = () => {};
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-utils.js'), 'utf8'), { window });
  vm.runInNewContext(source, {
    window, URLSearchParams, console,
    document: { getElementById: (id) => elements[id] || null },
    fetch: async (url) => {
      if (url === '/api/agentes') return {
        ok: true, clone: () => ({ json: async () => ({ agentes: [{ id: 1 }] }) }),
      };
      return { ok: true, json: async () => ({ empleos: [], pelotones: [] }) };
    },
    echarts: { init: () => {
      chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 900, height: 300 });
      chart.on = (_name, handler) => { chart.click = handler; };
      chart.off = () => {};
      return chart;
    } },
  }, { filename });

  app.testSetTemporalContext({
    rows: [
      { id: 1, agente_id: 1, agente_nombre: 'Ana', fecha: '2026-02-01' },
      { id: 2, agente_id: 2, agente_nombre: 'Luis', fecha: '2026-02-02' },
    ],
    servicios: [
      { asignacion_id: 1, actividad_id: 11 },
      { asignacion_id: 2, actividad_id: 12 },
    ],
    servicioKeyField: 'asignacion_id',
    metaData: { actividades: [
      { id_actividad: 11, nombre: 'Alerta', nivel_grupo_orden: 3, grupo_nombre: 'Grupo' },
      { id_actividad: 12, nombre: 'Servicio', nivel_grupo_orden: 3, grupo_nombre: 'Grupo' },
    ] },
    empleosMetaById: app.testEmpleos({ empleos: [] }),
  });

  await app.refreshDashboardPelotonActividadMatrix(null, 2026, 2);
  const getData = () => chart.getOption().series[0].data;
  const marked = () => getData().filter((item) => item.itemStyle && item.itemStyle.borderWidth === 2);
  assert.equal(marked().length, 0);
  chart.click({ dataIndex: 0, value: [0, 0, 1, '2026-02-01'] });
  assert.equal(marked().length, 1);
  assert.equal(marked()[0].value[3], '2026-02-01');
  assert.equal(table.rows[0].nombre, 'Ana');
  chart.click({ dataIndex: 3, value: [1, 1, 1, '2026-02-02'] });
  assert.equal(marked().length, 1);
  assert.equal(marked()[0].value[3], '2026-02-02');
  assert.equal(table.rows[0].nombre, 'Luis');
  assert.match(chart.renderToSVGString(), /#1f2937/);
  await app.refreshDashboardPelotonActividadMatrix(null, 2026, 2);
  assert.equal(marked().length, 1);
  assert.equal(marked()[0].value[3], '2026-02-02');
  chart.click({ dataIndex: 0, value: [0, 0, 1, '2026-02-01'] });
  assert.equal(marked().length, 1);
  assert.equal(marked()[0].value[3], '2026-02-01');
  assert.equal(table.rows[0].nombre, 'Ana');
  const matrix = chart;
  await app.refreshDashboardGrupoNivel3Stack(null, 2026, 2);
  const otherChart = chart;
  const otherSeries = otherChart.getOption().series;
  const index = otherSeries.findIndex((series) => series.name === 'Grupo');
  otherChart.click({ seriesIndex: index, dataIndex: 1, data: otherSeries[index].data[1] });
  assert.equal(matrix.getOption().series[0].data.filter((item) => item.itemStyle).length, 0);
  assert.equal(app._dashActividadDetalleSeleccion.type, 'grupo-nivel3');
  assert.equal(table.rows[0].nombre, 'Luis');
  await app.refreshDashboardPelotonActividadMatrix(null, 2026, 2);
  assert.equal(marked().length, 0);
  chart.click({ dataIndex: 0, value: [0, 0, 1, '2026-02-01'] });
  assert.equal(marked().length, 1);
  const currentMatrix = chart;
  await app.refreshDashboardStats();
  for (const id of ['chartEmpleo', 'chartPeloton']) {
    currentMatrix.click({ dataIndex: 0, value: [0, 0, 1, '2026-02-01'] });
    app._dashCharts[id].click({});
    assert.equal(currentMatrix.getOption().series[0].data.filter((item) => item.itemStyle).length, 0);
    assert.equal(app._dashActividadDetalleSeleccion, null);
    assert.equal(table.rows.length, 0);
    app._dashCharts[id].dispose();
  }
  currentMatrix.dispose();
  otherChart.dispose();
});
