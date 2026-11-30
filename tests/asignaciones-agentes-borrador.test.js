const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones.service');

test('el catálogo para un borrador nuevo excluye bajas y rebajados', async (t) => {
  const calls = [];
  t.mock.method(db, 'query', async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('to_regclass')) return { rows: [{ table_name: null }] };
    if (sql.includes('FROM agentes ag')) return { rows: [{ id_agente: 1 }] };
    return { rows: [] };
  });
  const meta = await service.getMeta('GRS1');
  assert.deepEqual(meta.agentes.map((row) => row.id_agente), [1]);
  const query = calls.find((call) => call.sql.includes('FROM agentes ag'));
  assert.deepEqual(query.params, ['GRS1']);
  assert.match(query.sql, /ag\.fecha_baja IS NULL/);
  assert.match(query.sql, /COALESCE\(ag\.situacion_id, ''\) <> 'REBASE'/);
});

test('al crear un borrador actualiza el catálogo y cancela si no se puede cargar', async () => {
  const calls = [];
  const button = {
    dataset: {},
    addEventListener(_event, handler) { this.click = handler; },
  };
  const app = {
    _asig: {
      headers: () => ({}),
      getPeriodo: () => ({ anio: 2026, mes: 9 }),
      showAlert: (message) => calls.push(message),
      refreshMetaResumenFromState() {},
    },
    asignacionesState: { devengosPollTimer: 1, meta: { agentes: [{ id_agente: 2 }] } },
    globalState: {},
    loadAsignacionesBorradores: async () => {},
  };
  let metaOk = false;
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    window: { GRS1Dashboard: app },
    document: {
      getElementById: (id) => id === 'btnConfirmarNuevoBorrador' ? button : null,
      querySelector: () => null,
      addEventListener() {},
    },
    HTMLInputElement: class {},
    fetch: async (url) => {
      calls.push(url);
      if (url === '/api/asignaciones/meta') {
        return { ok: metaOk, json: async () => ({ agentes: [{ id_agente: 1 }] }) };
      }
      return { ok: true, json: async () => ({ ok: true, borrador: { id: 8 } }) };
    },
  }, { filename });
  app.loadAsignacionesCuadrante = async () => {};
  app.setupAsignacionesEventListeners();

  await button.click();
  assert.ok(calls.includes('No se pudieron cargar metadatos de asignaciones'));
  assert.ok(!calls.includes('/api/asignaciones/borradores'));

  calls.length = 0;
  metaOk = true;
  await button.click();
  assert.deepEqual(calls.slice(0, 2), ['/api/asignaciones/meta', '/api/asignaciones/borradores']);
  assert.equal(app.asignacionesState.meta.agentes[0].id_agente, 1);
});

test('copiar un borrador excluye bajas y rebajados antes de copiar servicios', async (t) => {
  const calls = [];
  const client = {
    release() {},
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('MAX(version)')) return { rows: [{ next_version: 1 }] };
      if (sql.includes('INSERT INTO asignaciones_borradores')) return { rows: [{ id: 20 }] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  await service.createBorrador(
    { anio: 2026, mes: 9, nombre: 'Septiembre', copia_de_id: 8 },
    { id: 4 }, 'GRS1'
  );
  const copy = calls.find((call) => call.sql.includes('INSERT INTO asignaciones_borrador\n'));
  const services = calls.find((call) => call.sql.includes('INSERT INTO asignaciones_borrador_servicios'));
  assert.match(copy.sql, /ag\.id = ab\.agente_id AND ag\.ars_unidad_id = ab\.ars_unidad_id/);
  assert.match(copy.sql, /ag\.fecha_baja IS NULL/);
  assert.match(copy.sql, /COALESCE\(ag\.situacion_id, ''\) <> 'REBASE'/);
  assert.deepEqual(copy.params, ['GRS1', 20, 2026, 9, 4, 8]);
  assert.ok(calls.indexOf(copy) < calls.indexOf(services));
  assert.match(services.sql, /JOIN asignaciones_borrador dest/);
  assert.ok(!calls.some((call) => call.sql.includes('DELETE FROM asignaciones_borrador d')));
});

test('el cuadrante conserva asignaciones y servicios de agentes dados de baja o rebajados', async (t) => {
  const calls = [];
  const borrador = { id: 8, anio: 2026, mes: 9, propietario_id: 4 };
  const assignments = [
    { id: 11, agente_id: 2, agente_nombre: 'Baja' },
    { id: 12, agente_id: 3, agente_nombre: 'Rebajado' },
  ];
  const client = {
    release() {},
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [borrador] };
      if (sql.includes('FROM asignaciones_borrador ab\n') && sql.includes('JOIN turnos')) return { rows: assignments };
      if (sql.includes('FROM asignaciones asig\n') && sql.includes('JOIN turnos')) return { rows: assignments };
      if (sql.includes('FROM asignaciones_borrador_servicios bs')) {
        return { rows: [{ asignacion_borrador_id: 11, actividad_id: 21 }] };
      }
      if (sql.includes('FROM asignaciones_servicios s')) {
        return { rows: [{ asignacion_id: 12, actividad_id: 22 }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  const result = await service.getCuadrante(2026, 9, 8, { id: 4 }, 'GRS1');
  assert.deepEqual(result.borrador.map((row) => row.agente_id), [2, 3]);
  assert.deepEqual(result.definitivo.map((row) => row.agente_id), [2, 3]);
  assert.equal(result.borradorServicios[0].actividad_id, 21);
  assert.equal(result.definitivoServicios[0].actividad_id, 22);
  for (const sql of calls.filter((call) => call.sql.includes('JOIN turnos')).map((call) => call.sql)) {
    assert.doesNotMatch(sql, /ag\.fecha_baja IS NULL|COALESCE\(ag\.situacion_id, ''\) <> 'REBASE'/);
    assert.match(sql, /ag\.peloton_id, ag\.situacion_id/);
    assert.match(sql, /LEFT JOIN agentes_situacion/);
  }
});

test('el grid incluye agentes con asignaciones aunque no estén en el catálogo activo', () => {
  const container = {
    dataset: {}, removeAttribute() {}, addEventListener() {}, querySelector() { return null; },
  };
  const app = {
    _asig: {
      normalizeAgenteId: Number,
      agenteNombre: (ag) => ag.agente_nombre,
      getPlanningWindow: () => [{ key: '2026-09-01', dia: 1 }],
      getTurnoLabel: () => 'Normal',
      buildServiciosMap: (rows, key) => new Map(rows.map((row) => [
        row[key], [{ id: row.actividad_id }],
      ])),
    },
    asignacionesState: { meta: { agentes: [{ id_agente: 1, agente_nombre: 'Activo' }], actividades: [] } },
    globalState: {},
    escapeHtml: String,
  };
  class Tabulator {
    constructor(_selector, options) { this.options = options; }
    on() {}
    destroy() {}
  }
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones-grid.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    window: { GRS1Dashboard: app },
    document: {
      addEventListener() {},
      getElementById: (id) => id === 'asigGridContainer' ? container : null,
    },
    Tabulator, Map,
  }, { filename });
  app._asig.renderGridTabulator({
    control: { borrador_id: 8, estado: 'borrador' },
    borrador: [{ id: 11, agente_id: 2, agente_nombre: 'Baja', fecha: '2026-09-01', turno_id: 1 }],
    borradorServicios: [{ asignacion_borrador_id: 11, actividad_id: 21 }],
  }, 2026, 9);
  const rows = app._asig.tabulator.options.data;
  assert.equal(rows.length, 2);
  const inactive = rows.find((row) => row.agente_id === 2);
  assert.equal(inactive.nombre, 'Baja');
  assert.equal(inactive['dia_2026-09-01'].servicios[0].id, 21);

  app._asig.renderGridTabulator({
    control: { estado: 'sin_borrador' },
    definitivo: [{ id: 12, agente_id: 3, agente_nombre: 'Rebajado', fecha: '2026-09-01', turno_id: 1 }],
    definitivoServicios: [{ asignacion_id: 12, actividad_id: 22 }],
  }, 2026, 9);
  const definitivo = app._asig.tabulator.options.data.find((row) => row.agente_id === 3);
  assert.equal(definitivo.nombre, 'Rebajado');
  assert.equal(definitivo['dia_2026-09-01'].servicios[0].id, 22);
});
