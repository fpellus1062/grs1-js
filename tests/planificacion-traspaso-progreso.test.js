const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function cargarTraspaso(api) {
  const elements = {};
  const ids = [
    'planifTraspasarProgressBar', 'planifTraspasarProgressText',
    'planifTraspasarProgressTotal', 'planifTraspasarCopiadas',
    'planifTraspasarReemplazos', 'planifTraspasarErrores',
    'planifTraspasarLog', 'planifTraspasarResultado',
    'planifTraspasarConfirmPanel', 'planifTraspasarProgressPanel',
    'planifTraspasarConfirmBtn', 'planifTraspasarCancelBtn',
  ];
  ids.forEach((id) => {
    elements[id] = {
      style: {}, dataset: {}, childNodes: [],
      classList: { add() {}, remove() {} },
      setAttribute() {},
      appendChild(child) { this.childNodes.push(child); },
    };
  });
  elements.planifTraspasarProgressBar.parentElement = { style: {} };
  const document = {
    getElementById: (id) => elements[id] || null,
    querySelector: () => ({ value: '4' }),
    createElement: () => ({}),
  };
  const app = { planificacionApi: api };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-planificacion.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testHooks = { state, confirmarTraspasoCuadrante, resetTraspasoProgressUi }; })();'
  );
  vm.runInNewContext(source, { window: { GRS1Dashboard: app }, document }, { filename });
  app.testHooks.state.activeVersionId = 1;
  return { elements, hooks: app.testHooks };
}

test('oculta la barra al terminar y la restablece para otro traspaso', async () => {
  let elements;
  const api = {
    async traspasarCuadrantePrepare() { return { total: 1 }; },
    async traspasarCuadranteChunk() {
      assert.equal(elements.planifTraspasarProgressBar.parentElement.style.display, '');
      return { procesadas: 1, copiadas: 1, reemplazadas: 0, errores: 0 };
    },
  };
  const ui = cargarTraspaso(api);
  elements = ui.elements;
  await ui.hooks.confirmarTraspasoCuadrante();

  assert.equal(elements.planifTraspasarProgressBar.parentElement.style.display, 'none');
  assert.match(elements.planifTraspasarResultado.textContent, /Copiadas: 1/);
  assert.ok(elements.planifTraspasarLog.childNodes.length);
  ui.hooks.resetTraspasoProgressUi();
  assert.equal(elements.planifTraspasarProgressBar.parentElement.style.display, '');
  assert.equal(elements.planifTraspasarProgressBar.style.width, '0%');
});

test('oculta la barra sin filas y conserva el progreso ante un fallo', async () => {
  const empty = cargarTraspaso({
    async traspasarCuadrantePrepare() { return { total: 0 }; },
  });
  await empty.hooks.confirmarTraspasoCuadrante();
  assert.equal(empty.elements.planifTraspasarProgressBar.parentElement.style.display, 'none');
  assert.match(empty.elements.planifTraspasarResultado.textContent, /No hay filas/);

  const failed = cargarTraspaso({
    async traspasarCuadrantePrepare() { return { total: 1 }; },
    async traspasarCuadranteChunk() { throw new Error('fallo de prueba'); },
  });
  await failed.hooks.confirmarTraspasoCuadrante();
  assert.equal(failed.elements.planifTraspasarProgressBar.parentElement.style.display, '');
  assert.match(failed.elements.planifTraspasarResultado.textContent, /fallo de prueba/);
});
