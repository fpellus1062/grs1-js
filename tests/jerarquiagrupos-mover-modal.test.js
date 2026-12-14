const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  function element() {
    const listeners = new Map();
    return {
      textContent: '',
      disabled: false,
      addEventListener(name, fn) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(fn);
      },
      removeEventListener(name, fn) {
        if (listeners.has(name)) listeners.get(name).delete(fn);
      },
      emit(name) {
        return Promise.all(Array.from(listeners.get(name) || [], (fn) => fn()));
      },
    };
  }
  const elements = {
    modalMoverGrupoJer: element(),
    btnConfirmMoverGrupoJer: element(),
    moverGrupoJerOrigen: element(),
    moverGrupoJerDestino: element(),
  };
  const calls = [];
  const alerts = [];
  let shouldFail = false;
  const modal = {
    show() { calls.push({ type: 'show' }); },
    hide() { elements.modalMoverGrupoJer.emit('hide.bs.modal'); },
  };
  const app = { globalState: { token: 'test' } };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-jerarquiagrupos.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    `loadMeta = async function () {};
     loadGrupos = async function () {};
     selectGrupo = function () {};
     showAlert = function (id, message, type) { alerts.push({ id, message, type }); };
     app.testHooks = { state, handleTreeDrop }; })();`
  );
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app },
    document: { getElementById: (id) => elements[id] || null },
    bootstrap: { Modal: { getOrCreateInstance: () => modal } },
    fetch: async (url, options) => {
      calls.push({ type: 'fetch', url, options });
      return {
        ok: !shouldFail,
        json: async () => ({ message: 'No se pudo mover' }),
      };
    },
    alerts,
  }, { filename });
  const sourceGroup = { id_grupo: 1, nombre: '<Origen>', nivel: 1, orden: 0, activo: true };
  const targetGroup = { id_grupo: 2, nombre: 'Destino', nivel: 1, orden: 0, activo: true };
  app.testHooks.state.grupos = [sourceGroup, targetGroup];
  app.testHooks.state.gruposTree = [
    { ...sourceGroup, _children: [{ id_grupo: 3, nombre: 'Hijo', _children: [] }] },
    { ...targetGroup, _children: [] },
  ];
  return { app, calls, alerts, elements, modal, fail: () => { shouldFail = true; } };
}

test('el movimiento se solicita solo tras confirmar, con los nombres como texto', async () => {
  const { app, calls, elements } = setup();
  await app.testHooks.handleTreeDrop(1, 2);
  assert.equal(elements.moverGrupoJerOrigen.textContent, '<Origen>');
  assert.equal(elements.moverGrupoJerDestino.textContent, 'Destino');
  assert.equal(calls.filter((c) => c.type === 'fetch').length, 0);
  await elements.btnConfirmMoverGrupoJer.emit('click');
  const requests = calls.filter((c) => c.type === 'fetch');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/jerarquiagrupos/grupos/1');
  assert.equal(JSON.parse(requests[0].options.body).parent_id_grupo, 2);
  await elements.btnConfirmMoverGrupoJer.emit('click');
  assert.equal(calls.filter((c) => c.type === 'fetch').length, 1);
});

test('cancelar descarta el movimiento y no acumula confirmaciones', async () => {
  const { app, calls, elements, modal } = setup();
  await app.testHooks.handleTreeDrop(1, 2);
  modal.hide();
  await elements.btnConfirmMoverGrupoJer.emit('click');
  assert.equal(calls.filter((c) => c.type === 'fetch').length, 0);
  await app.testHooks.handleTreeDrop(1, 2);
  await elements.btnConfirmMoverGrupoJer.emit('click');
  assert.equal(calls.filter((c) => c.type === 'fetch').length, 1);
});

test('no se abre la modal para un descendiente y se muestra el error de API', async () => {
  const { app, calls, alerts, elements, fail } = setup();
  await app.testHooks.handleTreeDrop(1, 3);
  assert.equal(calls.length, 0);
  assert.match(alerts[0].message, /propio árbol/);
  fail();
  await app.testHooks.handleTreeDrop(1, 2);
  await elements.btnConfirmMoverGrupoJer.emit('click');
  assert.equal(alerts.at(-1).message, 'No se pudo mover');
  assert.equal(alerts.at(-1).type, 'danger');
});
