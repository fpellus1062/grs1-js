const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const cuadrantes = require('../src/services/cuadrantes.service');

const festivos = [
  { id: 1, calendario_id: 1, ambito: 'PERSONALIZADO', fecha: '2020-01-01', es_recurrente: true, nombre: 'Recurrente personalizado', color: '#111111' },
  { id: 2, calendario_id: 1, ambito: 'PERSONALIZADO', fecha: '2020-01-02', es_recurrente: true, nombre: 'Personalizado', color: '#222222' },
  { id: 7, calendario_id: 1, ambito: 'PERSONALIZADO', fecha: '2021-01-02', es_recurrente: true, nombre: 'Otro personalizado', color: '#777777' },
  { id: 8, calendario_id: 1, ambito: 'PERSONALIZADO', fecha: '2020-12-31', es_recurrente: true, nombre: 'Traspaso', color: '#888888' },
  { id: 3, calendario_id: 2, ambito: 'LOCAL', fecha: '2026-01-01', es_recurrente: false, nombre: 'Local exacto', color: '#333333' },
  { id: 4, calendario_id: 2, ambito: 'LOCAL', fecha: '2020-01-02', es_recurrente: true, nombre: 'Local recurrente', color: '#444444' },
  { id: 5, calendario_id: 3, ambito: 'LOCAL', fecha: '2026-01-01', es_recurrente: false, nombre: 'Otro local', color: '#555555' },
  { id: 6, calendario_id: 4, ambito: 'NACIONAL', fecha: '2026-01-01', es_recurrente: false, nombre: 'Nacional exacto', color: '#666666' },
];

function assertHolidayQuery(sql, params) {
  assert.deepEqual(params, ['GRS1', '2025-12-29', '2026-01-18']);
  assert.match(sql, /c\.ars_unidad_id = \$1/);
  assert.match(sql, /c\.activo = true/);
  assert.match(sql, /WHEN 'PERSONALIZADO' THEN 1[\s\S]*WHEN 'LOCAL' THEN 2[\s\S]*WHEN 'PROVINCIAL' THEN 3[\s\S]*WHEN 'AUTONOMICO' THEN 4[\s\S]*WHEN 'NACIONAL' THEN 5[\s\S]*END, c\.id, f\.id/);
  return { rows: festivos };
}

function savedDays(params) {
  return params[1].map((fecha, i) => ({
    fecha,
    num_semana: params[2][i],
    dia_semana: params[3][i],
    es_del_mes_ref: params[4][i],
    es_festivo: params[5][i],
    nombre_festivo: params[6][i],
    color_festivo: params[7][i],
  }));
}

function holidays(days) {
  return days.filter((d) => d.es_festivo).map((d) => ({
    fecha: d.fecha,
    nombre: d.nombre_festivo,
    color: d.color_festivo,
  }));
}

test('vista previa, creación y edición estructural eligen los mismos festivos', async (t) => {
  t.mock.method(db, 'query', async (sql, params) =>
    sql.includes('FROM cuadrantes_planificacion') ? { rows: [] } : assertHolidayQuery(sql, params));
  let insertedDays = [];
  const client = {
    release() {},
    async query(sql, params = []) {
      if (sql.includes('FROM festivos f')) return assertHolidayQuery(sql, params);
      if (sql.includes('INSERT INTO cuadrantes_planificacion_dias')) {
        insertedDays = savedDays(params);
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO cuadrantes_planificacion\n')) return { rows: [{ id: 42 }] };
      if (sql.includes('FOR UPDATE')) return { rows: [{ id: 42, estado: 'borrador', fecha_inicio: '2025-12-29', fecha_fin: '2026-01-18', anio_referencia: 2026, mes_referencia: 1 }] };
      if (sql.includes('UPDATE cuadrantes_planificacion\n')) return { rows: [{ id: 42 }] };
      if (sql.includes('SELECT * FROM cuadrantes_planificacion WHERE id')) return { rows: [{ id: 42 }] };
      if (sql.includes('SELECT fecha, num_semana')) return { rows: insertedDays };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);

  const preview = await cuadrantes.preview(2026, 1, 3, null, null, null, null, 'GRS1');
  const created = await cuadrantes.create({ anio: 2026, mes: 1, num_semanas: 3 }, { id: 1 }, 'GRS1');
  const updated = await cuadrantes.update(42, {
    fecha_inicio: '2025-12-29', fecha_fin: '2026-01-18', anio_referencia: 2026, mes_referencia: 1,
  }, 'GRS1');

  const expected = [
    { fecha: '2025-12-31', nombre: 'Traspaso', color: '#888888' },
    { fecha: '2026-01-01', nombre: 'Local exacto', color: '#333333' },
    { fecha: '2026-01-02', nombre: 'Personalizado', color: '#222222' },
  ];
  assert.deepEqual(holidays(preview.dias), expected);
  assert.deepEqual(holidays(created.dias), expected);
  assert.deepEqual(holidays(updated.dias), expected);
  assert.equal(created.dias.find((d) => d.fecha === '2026-01-03').es_festivo, false);
});

test('Planificación combina festivos de todos los calendarios activos y años visibles', async () => {
  const called = [];
  let hasActiveCalendars = true;
  const app = {
    globalState: { activeArsId: 'GRS1' },
    planificacionApi: {
      async listCalendariosByArs(id) {
        assert.equal(id, 'GRS1');
        return { data: [{ id: 1, activo: hasActiveCalendars }, { id: 2, activo: hasActiveCalendars }, { id: 3, activo: false }] };
      },
      async listFestivos(id) {
        called.push(id);
        return { data: id === 1
          ? [{ fecha: '2020-12-31', es_recurrente: true }]
          : [{ fecha: '2027-01-02', es_recurrente: false }, { fecha: '2020-12-31', es_recurrente: true }] };
      },
    },
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'getVisibleRange = function () { return { start: { year: 2026 }, end: { year: 2027 } }; }; app.testHooks = { state, cargarFestivos }; })();'
  );
  vm.runInNewContext(source, { window: { GRS1Dashboard: app } }, { filename });

  await app.testHooks.cargarFestivos();
  assert.deepEqual(called, [1, 2]);
  assert.deepEqual(Array.from(app.testHooks.state.festivosSet).sort(), [
    '2026-12-31', '2027-01-02', '2027-12-31',
  ]);
  hasActiveCalendars = false;
  await app.testHooks.cargarFestivos();
  assert.deepEqual(called, [1, 2]);
  assert.equal(app.testHooks.state.festivosSet.size, 0);
});
