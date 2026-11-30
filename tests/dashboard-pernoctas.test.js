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
  ]) elements[id] = { style: {}, dataset: {}, addEventListener() {} };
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
      { cuadrante_id: 1, mes: 1, id: 10, agente_id: 5, agente_tip: 'A', agente_nombre: 'Ana', fecha: '2025-12-31', actividad_id: 21 },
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
    'app.testRefreshPernoctas = refreshDashboardPernoctas; app.testEmpleos = buildDashboardEmpleosMetaMap; })();'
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
  assert.equal(table.rows[0].diasLabel, '31/12');
  assert.equal(table.rows[1].serviciosLabel, '');
  chart.click({ componentType: 'xAxis', value: 'Marzo' });
  assert.equal(table.rows.length, 0);
  assert.match(elements.dashActividadAgentsInfo.textContent, /Sin borradores activos/);
  app._dashPernoctasRequest = 2;
  chart.click({ componentType: 'series', dataIndex: 0 });
  assert.equal(table.rows.length, 0);
});
