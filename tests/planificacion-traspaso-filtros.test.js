const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DateTime } = require('luxon');
const controller = require('../src/controllers/planificacion.controller');
const service = require('../src/services/planificacion.service');
const db = require('../src/config/db');

async function request(body) {
  let result, error;
  await controller.traspasarCuadrante(
    { params: { versionId: '1' }, body, arsId: 'A', user: { id: 2 } },
    { json(value) { result = value; } },
    (err) => { error = err; }
  );
  return { result, error };
}

test('rechaza selección vacía, parámetros incompletos y paginación peligrosa', async (t) => {
  let llamadas = 0;
  t.mock.method(service, 'traspasarCuadranteChunk', async () => { llamadas++; return {}; });
  for (const body of [
    { cuadrante_id: 4, modo: 'chunk', offset: 0, limit: 1000, celdas: [] },
    { cuadrante_id: 4, modo: 'chunk', offset: 0, limit: 1000, sobrescribir: false },
    { cuadrante_id: 4, modo: 'chunk' },
    { cuadrante_id: 4, modo: 'chunk', offset: '', limit: 1000 },
    { cuadrante_id: 4, modo: 'chunk', offset: 1, limit: 1000, celdas: [{ agente_id: 1, fecha: '2026-01-01' }] },
    { cuadrante_id: 4, modo: 'chunk', offset: 0, limit: 1000, celdas: [{ agente_id: 1, fecha: '2026-02-31' }] },
    { cuadrante_id: 4, offset: 0, limit: 1000, celdas: [{ agente_id: 1, fecha: '2026-01-01' }] },
    { cuadrante_id: 4, modo: 'chunk', offset: 0, limit: 1000, celdas: [{ agente_id: 1, fecha: '2026-01-01' }], sobrescribir: 'false' },
  ]) {
    assert.ok((await request(body)).error);
  }
  assert.equal(llamadas, 0);
  assert.ok((await request({ cuadrante_id: 4, modo: 'chunk', offset: 0, limit: 1000 })).result.ok);
  assert.equal(llamadas, 1);
});

test('prepare y chunk aplican las mismas celdas y el cuadrante en SQL', async (t) => {
  const queries = [];
  const client = {
    release() {},
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes('FROM plan_borrador_version pbv')) return { rows: [{ version_id: 1, borrador_id: 2, plan_id: 3 }] };
      if (sql.includes('FROM cuadrantes_planificacion cp')) return { rows: [{ id: 4, estado: 'activo', anio_referencia: 2026, mes_referencia: 1 }] };
      if (sql.includes('COUNT(*)::int AS total')) return { rows: [{ total: 0 }] };
      if (sql.includes('FROM asignaciones_borradores') && sql.includes("estado <>")) return { rows: [{ id: 5 }] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  const celdas = [{ agente_id: 1, fecha: '2026-01-03' }];
  const args = { versionId: 1, cuadranteId: 4, arsId: 'A', celdas };
  await service.traspasarCuadrantePrepare(args);
  await service.traspasarCuadranteChunk({ ...args, userId: 2, offset: 0, limit: 1000 });
  const scoped = queries.filter(({ sql }) => sql.includes('jsonb_to_recordset'));
  assert.equal(scoped.length, 5);
  for (const query of scoped) assert.ok(query.params.includes(JSON.stringify(celdas)));
  assert.match(scoped.find(({ sql }) => sql.includes('SELECT pba.id')).sql, /cpd\.cuadrante_id = \$2/);
  assert.match(queries[0].sql, /p\.ars_unidad_id = \$2/);
});

test('cabeceras distinguen festivo, cuadrante activo y ambas condiciones', () => {
  const app = {};
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion-grid-data.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { window: { GRS1Dashboard: app } });
  const builder = app.createPlanificacionGridBuilders({
    getFestivosSet: () => new Set(['2026-01-01', '2026-01-03']),
    getCuadrantesPorFecha: () => new Map([
      ['2026-01-02', ['Enero 2026']],
      ['2026-01-03', ['Enero 2026', 'Turno "especial" & apoyo']],
    ]),
    escapeHtml: (text) => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
    meses: ['', 'Enero'],
  });
  const columns = builder.buildMonthGroupColumns([1, 2, 3].map((day) => DateTime.fromObject({ year: 2026, month: 1, day })))[0].columns;
  const render = (column) => {
    const element = { style: {} };
    const html = column.titleFormatter({ getColumn: () => ({ getElement: () => element }), getValue: () => column.title });
    return { html, background: element.style.backgroundColor };
  };
  const [festivo, cuadrante, ambos] = columns.map(render);
  assert.match(festivo.html, /Festivo/);
  assert.match(festivo.html, /●/);
  assert.equal(festivo.background, '#ffebee');
  assert.match(cuadrante.html, /title="2026-01-02 · Enero 2026"/);
  assert.equal(cuadrante.background, '#c9e6d3');
  assert.match(ambos.html, /title="2026-01-03 · Festivo · Enero 2026, Turno &quot;especial&quot; &amp; apoyo"/);
  assert.match(ambos.html, /●/);
  assert.equal(ambos.background, '#c9e6d3');
});
