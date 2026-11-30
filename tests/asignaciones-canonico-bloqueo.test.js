const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones.service');

const user = { id: 4 };
const draft = { id: 8, anio: 2026, mes: 9, propietario_id: 4, estado: 'borrador', nombre: 'Septiembre', version: 1 };

function mockDb(t, canonical) {
  const commands = [];
  const client = {
    release() {},
    async query(sql) {
      commands.push(sql);
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [draft] };
      if (sql.includes("estado IN ('validado', 'modificado')") && sql.includes('LIMIT 1')) {
        return { rows: canonical ? [canonical] : [] };
      }
      if (sql.includes('UPDATE asignaciones_borradores') && sql.includes('RETURNING *')) {
        return { rows: [{ ...draft, observaciones: 'texto' }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  return commands;
}

test('el canónico y un borrador sin canónico permiten modificar observaciones', async (t) => {
  for (const canonical of [null, { ...draft, estado: 'modificado' }]) {
    await t.test(canonical ? 'canónico modificado' : 'sin canónico', async (st) => {
      const commands = mockDb(st, canonical);
      const result = await service.updateBorradorObservaciones(8, 'texto', user, 'GRS1');
      assert.equal(result.observaciones, 'texto');
      assert.equal(commands.at(-1), 'COMMIT');
      assert.ok(commands.findIndex((sql) => sql.includes('pg_advisory_xact_lock')) <
        commands.findIndex((sql) => sql.includes('FOR UPDATE')));
    });
  }
});

test('un borrador distinto del canónico no se puede modificar ni validar', async (t) => {
  const calls = [
    () => service.updateBorradorObservaciones(8, 'texto', user, 'GRS1'),
    () => service.deleteBorradorCompletamente({ borrador_id: 8 }, user, 'GRS1'),
    () => service.upsert({ anio: 2026, mes: 9, borrador_id: 8, agente_id: 1, fecha: '2026-09-01' }, user, 'GRS1'),
    () => service.bulk({ anio: 2026, mes: 9, borrador_id: 8, agente_ids: [1], dias: [1] }, user, 'GRS1'),
    () => service.deleteBorrador({ anio: 2026, mes: 9, borrador_id: 8, agente_ids: [1], dias: [1] }, user, 'GRS1'),
    () => service.copiarMes({ destino_anio: 2026, destino_mes: 9, destino_borrador_id: 8 }, user, 'GRS1'),
    () => service.consolidarDevengosBorrador({ borradorId: 8, arsUnidadId: 'GRS1', user }),
    () => service.validar({ borrador_id: 8 }, user, 'GRS1'),
  ];
  for (const [index, call] of calls.entries()) {
    await t.test(String(index), async (st) => {
      const commands = mockDb(st, { ...draft, id: 9, estado: 'validado' });
      await assert.rejects(call, /solo de consulta/);
      assert.equal(commands.at(-1), 'ROLLBACK');
      assert.ok(!commands.some((sql) => /^\s*(UPDATE|INSERT|DELETE)\s/i.test(sql)));
    });
  }
});

test('una edición espera el cierre del periodo y comprueba el canónico después del bloqueo', async (t) => {
  let releaseLock;
  let canonical = null;
  let lockReached;
  const reached = new Promise((resolve) => { lockReached = resolve; });
  const client = {
    release() {},
    async query(sql) {
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) return { rows: [draft] };
      if (sql.includes('pg_advisory_xact_lock')) {
        lockReached();
        await new Promise((resolve) => { releaseLock = resolve; });
      }
      if (sql.includes("estado IN ('validado', 'modificado')")) return { rows: canonical ? [canonical] : [] };
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  const editing = service.updateBorradorObservaciones(8, 'texto', user, 'GRS1');
  await reached;
  canonical = { ...draft, id: 9, estado: 'validado' };
  releaseLock();
  await assert.rejects(editing, /solo de consulta/);
});

test('el worker vuelve a comprobar el canónico después de bloquear el periodo', async (t) => {
  const commands = [];
  const client = {
    release() {},
    async query(sql) {
      commands.push(sql);
      if (sql.includes('SELECT b.*')) {
        return { rows: [{ ...draft, ars_unidad_id: 'GRS1', devengos_pendientes: true }] };
      }
      if (sql.includes('SELECT * FROM asignaciones_borradores WHERE id')) {
        return { rows: [{ ...draft, estado: 'archivado', devengos_pendientes: true }] };
      }
      if (sql.includes("estado IN ('validado', 'modificado')") && sql.includes('LIMIT 1')) {
        return { rows: [{ ...draft, id: 9, estado: 'validado' }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  const result = await service.consolidarDevengosPendientesGlobal();
  assert.equal(result.skipped, true);
  assert.ok(commands.findIndex((sql) => sql.includes('pg_advisory_xact_lock')) <
    commands.findIndex((sql) => sql.includes('FOR UPDATE')));
  assert.ok(!commands.some((sql) => /^\s*(UPDATE|INSERT|DELETE)\s/i.test(sql)));
});

test('la interfaz marca el borrador no canónico sin impedir la consulta', () => {
  const elements = {};
  function element(id, disabled = false) {
    return elements[id] = {
      disabled, title: '', dataset: {}, value: '', readOnly: false,
      classList: { toggle(_name, hidden) { this.hidden = hidden; } },
    };
  }
  element('asigBorrador').value = '8';
  element('asigSoloConsultaBadge');
  element('btnAsigValidate');
  element('btnAsigBulk', true);
  element('editObservacionesBorrador');
  const app = {
    globalState: { userRole: 'admin' },
    asignacionesState: { borradores: [draft, { ...draft, id: 9 }], control: { borrador_id: 8, canonico: { id: 9 } } },
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones-utils.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    window: { GRS1Dashboard: app },
    document: {
      getElementById: (id) => elements[id] || null,
      createElement: () => ({}),
      head: { appendChild() {} },
    },
  }, { filename });

  app._asig.updateBorradorSoloConsultaUi();
  assert.equal(elements.asigSoloConsultaBadge.classList.hidden, false);
  assert.equal(elements.btnAsigValidate.disabled, true);
  assert.equal(elements.editObservacionesBorrador.readOnly, true);
  elements.asigBorrador.value = '9';
  app.asignacionesState.control.borrador_id = 9;
  app._asig.updateBorradorSoloConsultaUi();
  assert.equal(elements.btnAsigValidate.disabled, false);
  assert.equal(elements.btnAsigBulk.disabled, true);
  assert.equal(elements.editObservacionesBorrador.readOnly, false);
});

test('no abre el popup individual para un borrador de solo consulta', () => {
  const alerts = [];
  const app = {
    _asig: {
      isBorradorSoloConsulta: () => true,
      showAlert: (message, type) => alerts.push({ message, type }),
    },
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-asignaciones-modals.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    window: { GRS1Dashboard: app },
  }, { filename });

  app.openAsignacionCellModal({});
  assert.deepEqual(alerts, [{ message: 'Este borrador es solo de consulta', type: 'warning' }]);
});
