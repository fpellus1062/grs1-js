const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(initialState, withActivationHandler = true) {
  let cuadrante = {
    id: 7,
    nombre: 'Enero',
    estado: initialState,
    fecha_inicio: '2027-01-11',
    fecha_fin: '2027-02-07',
    num_semanas: 4,
    mes_referencia: 1,
    anio_referencia: 2027,
  };
  const elements = {
    planCuadGrid: { innerHTML: '' },
    planCuadAlert: { innerHTML: '' },
  };
  const calls = [];
  let failUpdate = false;
  const app = {
    getHeaders: () => ({}),
    escapeHtml: String,
  };
  if (withActivationHandler) {
    app.handleCuadranteActivado = async (id) => {
      calls.push(['activation', id]);
    };
  }
  const fetch = async (url, options = {}) => {
    calls.push([options.method || 'GET', url]);
    if (options.method === 'PUT') {
      if (failUpdate) {
        return {
          ok: false,
          headers: { get: () => 'application/json' },
          json: async () => ({ message: 'No se pudo actualizar' }),
        };
      }
      cuadrante = { ...cuadrante, ...JSON.parse(options.body) };
    }
    return {
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({ data: options.method === 'PUT' ? cuadrante : [cuadrante] }),
    };
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion-cuadrantes.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testHooks = { state, loadCuadrantes, changeState }; })();'
  );
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app },
    document: {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: () => [],
    },
    fetch,
  }, { filename });
  app.testHooks.state.year = 2027;
  return { app, calls, elements, failUpdate: () => { failUpdate = true; } };
}

for (const withHandler of [true, false]) {
  test(`activar actualiza la tarjeta ${withHandler ? 'con' : 'sin'} sincronización de asignaciones`, async () => {
    const { app, calls, elements } = setup('borrador', withHandler);
    await app.testHooks.loadCuadrantes();
    assert.match(elements.planCuadGrid.innerHTML, />Activar<\/button>/);
    await app.testHooks.changeState(7, 'activo');
    assert.match(elements.planCuadGrid.innerHTML, />Archivar<\/button>/);
    assert.match(elements.planCuadGrid.innerHTML, />activo<\/span>/);
    assert.match(elements.planCuadAlert.innerHTML, /Cuadrante activado/);
    assert.equal(calls.filter(([method]) => method === 'activation').length, withHandler ? 1 : 0);
  });
}

test('archivar actualiza la tarjeta', async () => {
  const { app, elements } = setup('activo');
  await app.testHooks.loadCuadrantes();
  await app.testHooks.changeState(7, 'archivado');
  assert.match(elements.planCuadGrid.innerHTML, />archivado<\/span>/);
  assert.match(elements.planCuadGrid.innerHTML, />Activar<\/button>/);
});

test('un error al activar conserva la tarjeta e informa del error', async () => {
  const { app, calls, elements, failUpdate } = setup('borrador');
  await app.testHooks.loadCuadrantes();
  failUpdate();
  await app.testHooks.changeState(7, 'activo');
  assert.match(elements.planCuadGrid.innerHTML, />borrador<\/span>/);
  assert.match(elements.planCuadAlert.innerHTML, /No se pudo actualizar/);
  assert.equal(calls.filter(([method]) => method === 'activation').length, 0);
});
