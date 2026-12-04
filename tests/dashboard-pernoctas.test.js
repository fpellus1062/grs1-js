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

test('el gráfico cuenta celdas únicas y selecciona los agentes del mes en la tabla', async () => {
  const elements = {};
  for (const id of [
    'chartPernoctas', 'chartPernoctasPlaceholder', 'dashPernoctasInfo',
    'dashActividadAgentsTitle', 'dashActividadAgentsInfo', 'dashActividadAgentsEmpty',
    'dashActividadAgentsTable', 'dashActividadAgentsExportBtn',
  ]) elements[id] = {
    style: {}, dataset: {}, listeners: {},
    addEventListener(event, callback) { this.listeners[event] = callback; },
  };
  let chart;
  let table;
  const data = {
    cuadrantes: [
      { id: 1, mes: 1, nombre: 'Cuadrante enero', tiene_borrador: true, tiene_canonico: true, tiene_definitivo: true },
      { id: 2, mes: 2, nombre: 'Cuadrante febrero', tiene_borrador: true, tiene_canonico: false, tiene_definitivo: false, borrador: { id: 8, nombre: 'Trabajo', version: 3 } },
      { id: 3, mes: 3, nombre: 'Cuadrante marzo', tiene_borrador: false, tiene_canonico: false, tiene_definitivo: true },
      { id: 4, mes: 1, nombre: 'Otro enero', tiene_borrador: true, tiene_canonico: true, tiene_definitivo: true },
      { id: 5, mes: 4, nombre: 'Cuadrante abril', tiene_borrador: false, tiene_canonico: false, tiene_definitivo: false },
      { id: 6, mes: 5, nombre: 'Cuadrante mayo', tiene_borrador: true, tiene_canonico: false, tiene_definitivo: false },
    ],
    asignaciones: [
      { cuadrante_id: 1, mes: 1, id: 10, agente_id: 5, agente_tip: 'A', agente_nombre: 'Ana', peloton_nombre: 'PLANA', peloton_color: '#ffeeaa', fecha: '2025-12-31', actividad_id: 21 },
      { cuadrante_id: 1, mes: 1, id: 10, agente_id: 5, agente_tip: 'A', agente_nombre: 'Ana', fecha: '2025-12-31', actividad_id: 22 },
      { cuadrante_id: 1, mes: 1, id: 11, agente_id: 6, agente_tip: 'B', agente_nombre: 'Luis', fecha: '2026-01-01', actividad_id: null },
      { cuadrante_id: 2, mes: 2, id: 12, agente_id: 5, agente_tip: 'A', agente_nombre: 'Ana', fecha: '2026-02-01', actividad_id: 21 },
    ],
  };
  const app = {
    globalState: { activeArsId: 'GRS1' },
    escapeHtml: String,
    getHeaders: () => ({}),
    _dashPernoctasRequest: 1,
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-layout.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testRefreshPernoctas = refreshDashboardPernoctas; app.testEmpleos = buildDashboardEmpleosMetaMap; app.testBuildDetails = buildDashboardAgentDetailRows; })();'
  );
  const window = {
    GRS1Dashboard: app,
    addEventListener() {},
    Tabulator: function (_element, options) {
      table = this;
      this.options = options;
      this.setData = (rows) => { this.rows = rows; };
      this.redraw = () => {};
      this.download = (...args) => { this.downloadArgs = args; };
    },
  };
  const utilsFile = path.join(__dirname, '..', 'public', 'js', 'dashboard-utils.js');
  vm.runInNewContext(fs.readFileSync(utilsFile, 'utf8'), { window });
  vm.runInNewContext(source, {
    window, URLSearchParams, console,
    document: { getElementById: (id) => elements[id] || null },
    fetch: async () => ({ ok: true, json: async () => data }),
    echarts: { init: () => {
      chart = { setOption(option) { this.option = option; }, on(_name, handler) { this.click = handler; }, dispose() {} };
      return chart;
    } },
  }, { filename });
  assert.equal(typeof app.refreshDashboardPelotonActividadMatrix, 'function');
  const contexto = {
    metaData: { actividades: [{ id_actividad: 21, actividad: 'AC', nombre: 'Actividad' }] },
    empleosMetaById: app.testEmpleos({ empleos: [] }),
  };
  await app.testRefreshPernoctas('8', 2026, 2, contexto, 1);
  assert.equal(chart.option.series[0].data[0], 2);
  assert.equal(chart.option.series[2].data[1], 1);
  assert.match(chart.option.tooltip.formatter([{ dataIndex: 1 }]), /Trabajo v3/);
  assert.match(elements.dashPernoctasInfo.textContent, /Un borrador por cuadrante/);
  assert.equal(chart.option.series[0].data[2], null);
  assert.equal(chart.option.xAxis.data.length, 6);
  assert.match(chart.option.xAxis.data[0], /Cuadrante enero/);
  assert.match(chart.option.xAxis.data[3], /Otro enero/);
  assert.equal(chart.option.series[1].data[2][1], 0);
  assert.equal(chart.option.series[3].data[4][1], 0);
  assert.equal(chart.option.series[3].label.formatter({ dataIndex: 4 }), 'Sin datos');
  assert.equal(chart.option.series[3].label.formatter({ dataIndex: 5 }), '0');
  assert.equal(chart.option.series[0].itemStyle.color, '#198754');
  assert.equal(chart.option.series[2].itemStyle.color, '#0d6efd');
  assert.equal(chart.option.legend.data[0], 'Definitivo');
  assert.equal(chart.option.legend.data[1], 'Borrador');
  const rendered = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1200, height: 300 });
  rendered.setOption(chart.option);
  const svg = rendered.renderToSVGString();
  assert.match(svg, /Borrador/);
  assert.match(svg, /Sin datos/);
  rendered.dispose();
  chart.click({ componentType: 'series', dataIndex: 0 });
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].tip, 'A');
  assert.equal(table.rows[0].peloton, 'PLANA');
  assert.equal(table.rows[0].pelotonColor, '#ffeeaa');
  assert.equal(table.rows[1].peloton, '-');
  assert.deepEqual(Array.from(table.options.columns, (column) => column.field),
    ['tip', 'nombre', 'peloton', 'empleo', 'serviciosLabel', 'diasLabel']);
  elements.dashActividadAgentsExportBtn.listeners.click();
  assert.equal(table.downloadArgs[0], 'xlsx');
  assert.equal(table.options.columns[2].title, 'Pelotón');
  assert.equal(table.rows[0][table.options.columns[2].field], 'PLANA');
  const pelotonColumn = table.options.columns[2];
  const badge = (data) => pelotonColumn.formatter({
    getValue: () => data.peloton,
    getRow: () => ({ getData: () => data }),
  });
  assert.match(badge(table.rows[0]), /class="badge".*background:#ffeeaa.*color:#212529/);
  assert.match(badge({ peloton: 'Sin color', pelotonColor: '' }), /background:#888888/);
  assert.equal(badge(table.rows[1]), '-');
  assert.equal(table.rows[0].diasLabel, '31/12');
  assert.equal(table.rows[1].serviciosLabel, '');
  const serviceRows = app.testBuildDetails(
    [{ id: 44, agente_id: 10, agente_nombre: 'Sara', peloton_nombre: '2ª Compañía', color_peloton: '#123456', fecha: '2026-01-01' }],
    new Map(),
    { includeAgentsWithoutServices: true }
  );
  assert.equal(serviceRows[0].peloton, '2ª Compañía');
  assert.equal(serviceRows[0].pelotonColor, '#123456');
  assert.match(badge(serviceRows[0]), /background:#123456.*color:#ffffff/);
  chart.click({ componentType: 'xAxis', value: 'Marzo' });
  assert.equal(table.rows.length, 0);
  assert.match(elements.dashActividadAgentsInfo.textContent, /Sin borradores activos/);
  app._dashPernoctasRequest = 2;
  chart.click({ componentType: 'series', dataIndex: 0 });
  assert.equal(table.rows.length, 0);
});

test('no disponibles apila servicios de distintos grupos y mantiene el detalle seleccionado', async () => {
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
    ],
    servicioKeyField: 'asignacion_id',
    metaData: { actividades: [
      { id_actividad: 11, nombre: 'Baja', nivel_grupo_orden: 3, grupo_nombre: 'Salud', color: '#ff0000' },
      { id_actividad: 12, nombre: 'Permiso', nivel_grupo_orden: 3, grupo_nombre: 'Ausencias', color: '#0000ff' },
      { id_actividad: 13, nombre: 'Baja', nivel_grupo_orden: 3, grupo_nombre: 'Ausencias', color: '#00ff00' },
      { id_actividad: 14, nombre: 'Disponible', nivel_grupo_orden: 2, grupo_nombre: 'Otros' },
    ] },
    empleosMetaById: app.testEmpleos({ empleos: [] }),
  });

  await app.refreshDashboardGrupoNivel3Stack(null, 2026, 2);
  const series = chart.option.series;
  assert.equal(series.length, 3);
  assert.ok(series.every((item) => item.type === 'bar' && item.stack === 'no-disponibles'));
  const salud = series.find((item) => item.name === 'Salud · Baja');
  const permiso = series.find((item) => item.name === 'Ausencias · Permiso');
  const ausencia = series.find((item) => item.name === 'Ausencias · Baja');
  assert.deepEqual(Array.from(salud.data, (item) => item.value), [2, 0]);
  assert.deepEqual(Array.from(permiso.data, (item) => item.value), [1, 1]);
  assert.deepEqual(Array.from(ausencia.data, (item) => item.value), [1, 0]);
  assert.equal(salud.itemStyle.color, '#ff0000');
  assert.equal(permiso.itemStyle.color, '#0000ff');
  assert.equal(ausencia.itemStyle.color, '#00ff00');
  const tooltip = chart.option.tooltip.formatter([
    { dataIndex: 0, value: 1, seriesName: permiso.name, data: permiso.data[0], marker: '' },
  ]);
  assert.match(tooltip, /Ausencias · Permiso: <b>1<\/b>/);

  const rendered = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1200, height: 300 });
  rendered.setOption(chart.option);
  assert.match(rendered.renderToSVGString(), /Ausencias · Permiso/);
  rendered.dispose();

  chart.click({ seriesIndex: series.indexOf(permiso), dataIndex: 0, data: permiso.data[0] });
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0].nombre, 'Ana');
  assert.match(elements.dashActividadAgentsInfo.textContent, /Ausencias · Permiso/);
  await app.refreshDashboardGrupoNivel3Stack(null, 2026, 2);
  const selected = chart.option.series.find((item) => item.name === 'Ausencias · Permiso');
  assert.equal(selected.data[0].itemStyle.borderWidth, 2);
  assert.equal(table.rows.length, 1);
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
  const index = otherSeries.findIndex((series) => series.name === 'Grupo · Servicio');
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
