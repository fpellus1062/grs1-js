const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const service = require('../src/services/dashboard-carga-anual.service');
const controller = require('../src/controllers/asignaciones.controller');

test('agrupa por cuadrante, pelotón y grupo directo, conservando cuadrantes sin asignaciones', async (t) => {
  const rows = [
    { cuadrante_id: 1, cuadrante_nombre: 'Enero', mes_referencia: 1, fecha_inicio: '2025-12-29', fecha_fin: '2026-02-01', peloton_id: 'P1', peloton_nombre: 'Primero', agentes: 4, grupo_id: 8, grupo_nombre: 'Raíz', total: 6 },
    { cuadrante_id: 1, cuadrante_nombre: 'Enero', mes_referencia: 1, fecha_inicio: '2025-12-29', fecha_fin: '2026-02-01', peloton_id: 'P1', peloton_nombre: 'Primero', agentes: 4, grupo_id: 9, grupo_nombre: 'Subgrupo', total: 2 },
    { cuadrante_id: 2, cuadrante_nombre: 'Otro enero', mes_referencia: 1, fecha_inicio: '2026-01-01', fecha_fin: '2026-01-31', peloton_id: 'P2', peloton_nombre: 'Segundo', agentes: 1, grupo_id: null, total: null },
    { cuadrante_id: 3, cuadrante_nombre: 'Febrero', mes_referencia: 2, fecha_inicio: '2026-02-01', fecha_fin: '2026-02-28', agentes: null, total: null },
  ];
  let query;
  t.mock.method(db, 'query', async (sql, params) => {
    query = { sql, params };
    return { rows };
  });
  const result = await service.getCargaAnual('GRS1', 2026);
  assert.deepEqual(query.params, ['GRS1', 2026]);
  assert.match(query.sql, /anio_referencia = \$2/);
  assert.match(query.sql, /a\.fecha = d\.fecha/);
  assert.doesNotMatch(query.sql, /a\.(anio|mes) =/);
  assert.match(query.sql, /COUNT\(DISTINCT agente_id\)/);
  assert.match(query.sql, /COUNT\(DISTINCT \(a\.agente_id, a\.fecha, s\.actividad_id\)\)/);
  assert.match(query.sql, /act\.grupo_id/);
  assert.equal(result.cuadrantes.length, 3);
  assert.equal(result.cuadrantes[0].fecha_inicio, '2025-12-29');
  assert.equal(result.cuadrantes[0].personal.P1, 4);
  assert.equal(result.cuadrantes[0].cargas.P1['8'], 6);
  assert.equal(result.cuadrantes[0].cargas.P1['9'], 2);
  assert.deepEqual(result.cuadrantes[1].cargas, {});
  assert.deepEqual(result.cuadrantes[2].personal, {});
});

test('el controlador valida el año y transmite la unidad', async (t) => {
  let error;
  await controller.getCargaAnualDashboard({ query: { anio: '2026.5' } }, {}, (e) => { error = e; });
  assert.equal(error.statusCode, 400);
  let args;
  t.mock.method(service, 'getCargaAnual', async (...values) => {
    args = values;
    return { cuadrantes: [], pelotones: [], grupos: [] };
  });
  let body;
  await controller.getCargaAnualDashboard({ query: { anio: '2026' }, arsId: 'GRS1' },
    { json(value) { body = value; } }, (e) => { throw e; });
  assert.deepEqual(args, ['GRS1', 2026]);
  assert.equal(body.ok, true);
});

function dashboardHarness(fetch) {
  const elements = {};
  const charts = [];
  for (const id of ['dashCargaPelotones', 'dashCargaPelotonesSummary', 'dashCargaStatus',
    'dashCargaMatrices', 'dashCargaLeyenda', 'dashCargaMedida', 'dashCargaTodos', 'dashCargaNinguno']) {
    elements[id] = {
      dataset: {}, listeners: {}, innerHTML: '', textContent: '', hidden: false,
      addEventListener(name, callback) { this.listeners[name] = callback; },
    };
  }
  elements.dashCargaMatrices.querySelectorAll = () =>
    Array.from(elements.dashCargaMatrices.innerHTML.matchAll(/data-carga-chart/g), () => ({}));
  elements.dashCargaMedida.value = 'total';
  const app = { globalState: { activeArsId: 'GRS1', token: 'test' }, getHeaders: () => ({}) };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-carga-anual.js'), 'utf8');
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app },
    document: { getElementById: (id) => elements[id] },
    echarts: { init: () => {
      const chart = {
        setOption(option) { this.option = option; },
        dispose() { this.disposed = true; },
        resize() {},
      };
      charts.push(chart);
      return chart;
    } },
    fetch, console, Set, encodeURIComponent,
  });
  return { app, elements, charts };
}

function sampleData(name = 'Enero') {
  return {
    pelotones: [{ id: 'P1', nombre: 'Primero' }, { id: 'P2', nombre: 'Segundo' }],
    grupos: [{ id: '1', nombre: 'Seguridad' }, { id: '2', nombre: 'Otro' }],
    cuadrantes: [
      { id: 1, nombre: name, fecha_inicio: '2025-12-29', fecha_fin: '2026-02-01',
        personal: { P1: 4, P2: 2 }, cargas: { P1: { 1: 6 }, P2: { 1: 2 } } },
      { id: 2, nombre: 'Otro enero', fecha_inicio: '2026-01-01', fecha_fin: '2026-01-31',
        personal: {}, cargas: {} },
    ],
  };
}

test('las matrices comparten escala y permiten comparar total y media, ceros y ausencia de datos', async () => {
  let calls = 0;
  const { app, elements: el, charts } = dashboardHarness(async () => {
    calls++;
    return { ok: true, json: async () => sampleData() };
  });
  await app.refreshDashboardCargaAnual(2026);
  assert.match(el.dashCargaMatrices.innerHTML, /Enero/);
  assert.match(el.dashCargaMatrices.innerHTML, /Otro enero/);
  assert.equal(charts.length, 2);
  assert.equal(charts[0].option.series[0].type, 'heatmap');
  assert.deepEqual(Array.from(charts[0].option.series[0].data[0].value), [0, 0, 6]);
  assert.deepEqual(Array.from(charts[0].option.series[0].data[1].value), [1, 0, 0]);
  assert.equal(charts[1].option.series[1].data.length, 4);
  assert.equal(charts[1].option.series[1].itemStyle.color, '#e9ecef');
  assert.match(charts[0].option.tooltip.formatter({
    value: [0, 0, 6], seriesIndex: 0, data: charts[0].option.series[0].data[0],
  }), /6 servicios \/ 4 agentes asignados = 1,5 por agente/);
  assert.equal(charts[0].option.visualMap.max, 6);
  assert.equal(charts[1].option.visualMap.max, 6);
  assert.match(el.dashCargaLeyenda.innerHTML, /0 .* 6/);
  el.dashCargaMedida.value = 'media';
  el.dashCargaMedida.listeners.change();
  assert.equal(charts[0].disposed, true);
  assert.equal(charts[2].option.series[0].data[0].value[2], 1.5);
  assert.equal(charts[2].option.visualMap.max, 1.5);
  assert.equal(charts[3].option.visualMap.max, 1.5);
  assert.match(el.dashCargaLeyenda.innerHTML, /0 .* 1,5/);
  el.dashCargaPelotones.listeners.change({ target: { matches: () => true, value: 'P1', checked: false } });
  assert.doesNotMatch(el.dashCargaMatrices.innerHTML, /Primero/);
  assert.equal(charts[4].option.yAxis.data.length, 1);
  assert.equal(charts[4].option.yAxis.data[0], 'Segundo');
  assert.match(el.dashCargaLeyenda.innerHTML, /0 .* 1/);
  el.dashCargaNinguno.listeners.click();
  assert.equal(charts[4].disposed, true);
  assert.equal(Object.keys(app._dashCharts).length, 0);
  assert.match(el.dashCargaStatus.textContent, /Selecciona/);
  el.dashCargaTodos.listeners.click();
  assert.match(el.dashCargaMatrices.innerHTML, /Primero/);
  await app.refreshDashboardCargaAnual(2026);
  assert.equal(calls, 1);
});

test('un cambio de año descarta respuestas obsoletas', async () => {
  const responses = [];
  const { app, elements } = dashboardHarness(() => new Promise((resolve) => responses.push(resolve)));
  const first = app.refreshDashboardCargaAnual(2025);
  const second = app.refreshDashboardCargaAnual(2026);
  responses[1]({ ok: true, json: async () => sampleData('Año nuevo') });
  await second;
  responses[0]({ ok: true, json: async () => sampleData('Año antiguo') });
  await first;
  assert.match(elements.dashCargaMatrices.innerHTML, /Año nuevo/);
  assert.doesNotMatch(elements.dashCargaMatrices.innerHTML, /Año antiguo/);
});
