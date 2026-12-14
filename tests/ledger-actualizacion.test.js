const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createLedger({ canConsolidar = true, fetch }) {
  const elements = {};
  for (const id of [
    'ledgerPendientesWarning', 'ledgerConsolidarPendientes', 'ledgerPendientesPill',
    'ledgerSaldosEmptyMsg', 'ledgerSaldosPanel', 'ledgerSaldosHint',
    'ledgerMovimientosEmptyMsg', 'ledgerMovimientosPanel', 'ledgerMovimientosHint',
    'ledgerAnioInput',
  ]) {
    const classes = new Set();
    elements[id] = {
      style: {}, value: id === 'ledgerAnioInput' ? '2027' : '',
      classList: {
        add: (value) => classes.add(value),
        toggle: (value, enabled) => enabled ? classes.add(value) : classes.delete(value),
        contains: (value) => classes.has(value),
      },
    };
  }
  const emptyText = {};
  elements.ledgerSaldosEmptyMsg.querySelector = () => emptyText;
  const app = {
    globalState: { activeArsId: 'GRS1' },
    hasPermission: () => canConsolidar,
    getHeaders: () => ({}),
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-ledger.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testState = st; })();'
  );
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app },
    document: { getElementById: (id) => elements[id] || null },
    fetch, URLSearchParams, console: { error() {} },
  }, { filename });
  const tables = [];
  app.testState.saldosTabulator = {
    setData(rows) { tables.push(rows); },
    deselectRow() {},
    getSelectedRows() { return []; },
    redraw() {},
  };
  app.testState.saldosReady = Promise.resolve();
  return { app, elements, tables };
}

function response(body, ok = true) {
  return { ok, json: async () => body };
}

test('al entrar consolida pendientes antes de consultar saldos sin caché', async () => {
  const calls = [];
  let pending = 2;
  const ledger = createLedger({ fetch: async (url, options) => {
    calls.push([url, options]);
    if (url.includes('pendientes-resumen')) return response({ total_borradores_pendientes: pending });
    if (url.includes('consolidar-pendientes')) {
      pending = 0;
      return response({ ok: true });
    }
    return response({ saldos: [{ agente_id: 1, saldo_total: 4 }] });
  } });
  await ledger.app.refreshLedger();
  assert.deepEqual(calls.map(([url]) => url.split('?')[0]), [
    '/api/asignaciones/devengos/pendientes-resumen',
    '/api/asignaciones/devengos/consolidar-pendientes',
    '/api/asignaciones/devengos/pendientes-resumen',
    '/api/asignaciones-reglas/ledger-saldos-mensuales',
  ]);
  assert.equal(calls[1][1].method, 'POST');
  assert.ok(calls.every(([, options]) => options.cache === 'no-store'));
  assert.equal(ledger.tables[0][0].saldo_total, 4);
  assert.ok(ledger.elements.ledgerPendientesWarning.classList.contains('d-none'));
  assert.equal(ledger.elements.ledgerSaldosPanel.style.display, '');
});

test('sin permiso muestra el saldo y avisa de los borradores pendientes', async () => {
  const calls = [];
  const ledger = createLedger({ canConsolidar: false, fetch: async (url) => {
    calls.push(url);
    return url.includes('pendientes-resumen')
      ? response({ total_borradores_pendientes: 3 })
      : response({ saldos: [{ agente_id: 1 }] });
  } });
  await ledger.app.refreshLedger();
  assert.equal(calls.length, 2);
  assert.ok(calls.every((url) => !url.includes('consolidar-pendientes')));
  assert.match(ledger.elements.ledgerPendientesWarning.textContent, /3 borrador/);
  assert.equal(ledger.elements.ledgerConsolidarPendientes.disabled, true);
  assert.equal(ledger.tables.length, 1);
});

test('sin pendientes cada entrada consulta de nuevo sin consolidar', async () => {
  const calls = [];
  const ledger = createLedger({ fetch: async (url) => {
    calls.push(url);
    return url.includes('pendientes-resumen')
      ? response({ total_borradores_pendientes: 0 })
      : response({ saldos: [{ agente_id: calls.length }] });
  } });
  await ledger.app.refreshLedger();
  await ledger.app.refreshLedger();
  assert.equal(ledger.tables.length, 2);
  assert.notEqual(ledger.tables[0][0].agente_id, ledger.tables[1][0].agente_id);
  assert.ok(calls.every((url) => !url.includes('consolidar-pendientes')));
});

test('un fallo de recálculo avisa y consulta los saldos disponibles', async () => {
  const ledger = createLedger({ fetch: async (url) => {
    if (url.includes('pendientes-resumen')) return response({ total_borradores_pendientes: 1 });
    if (url.includes('consolidar-pendientes')) return response({ message: 'Regla incorrecta' }, false);
    return response({ saldos: [{ agente_id: 1 }] });
  } });
  await ledger.app.refreshLedger();
  assert.match(ledger.elements.ledgerPendientesWarning.textContent, /Regla incorrecta/);
  assert.equal(ledger.tables.length, 1);
});

test('si falla la consulta de saldos oculta los datos anteriores', async () => {
  let fail = false;
  const ledger = createLedger({ fetch: async (url) => {
    if (url.includes('pendientes-resumen')) return response({ total_borradores_pendientes: 0 });
    return fail ? response({ message: 'Error' }, false) : response({ saldos: [{ agente_id: 1 }] });
  } });
  await ledger.app.refreshLedger();
  fail = true;
  await ledger.app.refreshLedger();
  assert.equal(ledger.elements.ledgerSaldosPanel.style.display, 'none');
  assert.equal(ledger.elements.ledgerSaldosHint.textContent, 'Error al cargar');
});

test('una consulta anterior no sustituye los datos de la última entrada', async () => {
  let resolveFirst;
  let count = 0;
  const ledger = createLedger({ fetch: async (url) => {
    if (url.includes('pendientes-resumen')) {
      count += 1;
      if (count === 1) return new Promise((resolve) => { resolveFirst = resolve; });
      return response({ total_borradores_pendientes: 0 });
    }
    return response({ saldos: [{ agente_id: 2 }] });
  } });
  const first = ledger.app.refreshLedger();
  const second = ledger.app.refreshLedger();
  await second;
  resolveFirst(response({ total_borradores_pendientes: 1 }));
  await first;
  assert.equal(ledger.tables.length, 1);
  assert.equal(ledger.tables[0][0].agente_id, 2);
});

test('el resumen de pendientes admite permisos de lectura de Ledger', async (t) => {
  const permisos = require('../src/services/permisos.service');
  t.mock.method(permisos, 'tieneAlgunPermiso', async (_roleId, required) =>
    required.includes('asignaciones-reglas:leer')
  );
  const router = require('../src/routes/asignaciones.routes');
  const route = router.stack.find((layer) =>
    layer.route && layer.route.path === '/devengos/pendientes-resumen'
  ).route;
  let allowed = false;
  await route.stack[0].handle(
    { user: { role_id: 1 }, method: 'GET' },
    { status() { throw new Error('Acceso denegado'); } },
    () => { allowed = true; }
  );
  assert.equal(allowed, true);
});

test('las consultas de pendientes, saldos y movimientos no admiten caché HTTP', async (t) => {
  const asignaciones = require('../src/services/asignaciones.service');
  const reglas = require('../src/services/asignaciones-reglas.service');
  const asignacionesController = require('../src/controllers/asignaciones.controller');
  const reglasController = require('../src/controllers/asignaciones-reglas.controller');
  t.mock.method(asignaciones, 'getDevengosPendientesResumen', async () => ({ total_borradores_pendientes: 0 }));
  t.mock.method(reglas, 'getLedgerSaldosMensuales', async () => []);
  t.mock.method(reglas, 'getLedgerMovimientos', async () => []);
  for (const handler of [
    asignacionesController.getDevengosPendientesResumen,
    reglasController.getLedgerSaldosMensuales,
    reglasController.getLedgerMovimientos,
  ]) {
    const headers = {};
    let result;
    await handler(
      { arsId: 'GRS1', query: { anio: '2027', agente_id: '1' } },
      { setHeader: (name, value) => { headers[name] = value; }, json: (body) => { result = body; } },
      (error) => { throw error; }
    );
    assert.equal(headers['Cache-Control'], 'no-store');
    assert.equal(result.ok, true);
  }
});
