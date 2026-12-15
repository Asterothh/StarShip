/* ============================================================
   ÓRBITA PY — interfaz: editor, consola, niveles y animación
   ============================================================ */
'use strict';

const CLAVE_PROGRESO = 'orbitapy-progreso';
const CLAVE_SONIDO = 'orbitapy-sonido';
const CELDA = 44;              // píxeles lógicos por celda
const DIR_A_ANG = [0, 90, 180, 270]; // dir -> ángulo en grados (canvas)

const $ = (sel) => document.querySelector(sel);

const estado = {
  nivelActual: 0,
  progreso: 0,          // último nivel superado (0 = ninguno)
  desbloquearTodo: false, // modo test (solo sesión): desbloquea todos los niveles; NO se persiste
  velocidad: 200,       // ms por tick
  sim: null,            // simulación inicial (snapshot visual)
  visInicio: null,      // snapshot del estado visual inicial del nivel: para restaurar el tablero al cerrar un overlay de fallo
  anim: null,           // animación en curso
  efectos: [],
  finalizado: false,
};

/* ---------------- Consola ---------------- */

const consola = $('#consola');

function consolaLinea(texto, clase) {
  const div = document.createElement('div');
  div.className = 'consola-linea' + (clase ? ' ' + clase : '');
  div.textContent = texto;
  consola.appendChild(div);
  consola.scrollTop = consola.scrollHeight;
}

function consolaLimpiar() {
  consola.innerHTML = '';
}

/* ---------------- Botones Ejecutar / Parar ---------------- */

/* Único punto que decide el estado de #btn-ejecutar y #btn-parar:
   Ejecutar se deshabilita (y Parar aparece) solo mientras hay animación activa.
   Debe llamarse en cada transición: iniciar animación, terminar, cancelar,
   cambiar de nivel o producirse un error. */
function actualizarBotonEjecutar() {
  const animActiva = !!estado.anim;
  $('#btn-ejecutar').disabled = animActiva;
  const btnParar = $('#btn-parar');
  if (animActiva) btnParar.classList.remove('oculto');
  else btnParar.classList.add('oculto');
}

/* ---------------- Editor con números de línea ---------------- */

const editor = $('#editor');
const gutter = $('#gutter');

function actualizarGutter() {
  const n = editor.value.split('\n').length;
  let html = '';
  for (let i = 1; i <= n; i++) html += `<span>${i}</span>`;
  gutter.innerHTML = html;
  sincronizarScroll();
}

function sincronizarScroll() {
  gutter.scrollTop = editor.scrollTop;
}

editor.addEventListener('input', () => { actualizarGutter(); actualizarAutocompletar(); guardarBorrador(); });
editor.addEventListener('scroll', sincronizarScroll);

editor.addEventListener('keydown', (e) => {
  const acVisible = autocompleteVisible();
  // Flechas: mueven la selección de sugerencias (solo con el desplegable abierto)
  if (acVisible && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    moverSeleccionAC(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  // Tab: con sugerencias visibles acepta la seleccionada;
  // si no, inserta 4 espacios (la indentación es sagrada en Python)
  if (e.key === 'Tab') {
    e.preventDefault();
    if (acVisible) { aceptarAutocompletar(selAC); return; }
    const { selectionStart: ini, selectionEnd: fin } = editor;
    editor.setRangeText('    ', ini, fin, 'end');
    actualizarGutter();
    guardarBorrador(); // setRangeText NO dispara el evento `input`: persistir el borrador a mano
    return;
  }
  // Ctrl+Enter ejecuta SIEMPRE (con el desplegable abierto o no)
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    ocultarAutocompletar();
    ejecutar();
    return;
  }
  // Enter sin Ctrl: si hay sugerencias, acepta la seleccionada (y no propaga
  // al listener de window); si no, autoindentación
  if (e.key === 'Enter') {
    if (acVisible) {
      e.preventDefault();
      e.stopPropagation();
      aceptarAutocompletar(selAC);
      return;
    }
    e.preventDefault();
    const ini = editor.selectionStart;
    const texto = editor.value;
    const inicioLinea = texto.lastIndexOf('\n', ini - 1) + 1;
    const prefijo = texto.slice(inicioLinea, ini).match(/^[\t ]*/)[0];
    let sangria = prefijo.replace(/\t/g, '    ');
    if (texto.slice(inicioLinea, ini).trimEnd().endsWith(':')) sangria += '    ';
    editor.setRangeText('\n' + sangria, ini, editor.selectionEnd, 'end');
    actualizarGutter();
    guardarBorrador(); // setRangeText NO dispara el evento `input`: persistir el borrador a mano
  }
  // Escape: cierra las sugerencias (el cierre de la ayuda vive en window)
  if (e.key === 'Escape' && acVisible) {
    e.stopPropagation();
    ocultarAutocompletar();
  }
});

/* ---------------- Niveles: pestañas y briefing ---------------- */

const contNiveles = $('#niveles');

function cargarProgreso() {
  try {
    estado.progreso = parseInt(localStorage.getItem(CLAVE_PROGRESO) || '0', 10) || 0;
  } catch { estado.progreso = 0; }
}

function guardarProgreso() {
  try { localStorage.setItem(CLAVE_PROGRESO, String(estado.progreso)); } catch { /* sin persistencia */ }
}

/* ---------------- Borrador del editor (por nivel) ---------------- */

/* El contenido del editor se guarda por nivel (clave orbitapy-borrador-<id>)
   cada vez que el jugador teclea, y se restaura al volver a ese nivel. Es
   independiente del progreso: ni completar una misión ni borrar el progreso
   eliminan el borrador, para no perder el código ya escrito. */
function claveBorrador(idNivel) { return `orbitapy-borrador-${idNivel}`; }

function guardarBorrador() {
  const nv = NIVELES[estado.nivelActual];
  try { localStorage.setItem(claveBorrador(nv.id), editor.value); } catch { /* sin persistencia */ }
}

function leerBorrador(idNivel) {
  try {
    const guardado = localStorage.getItem(claveBorrador(idNivel));
    return guardado == null ? null : guardado;
  } catch { return null; }
}

/* Capítulo de un nivel: niveles 0-5 → capítulo 1, niveles 6-11 → capítulo 2.
   Fuente única de verdad compartida por los chips y el panel de ayuda. */
function capituloDeNivel(i) { return i < 6 ? 1 : 2; }

function construirPestanas() {
  contNiveles.innerHTML = '';
  /* Los capítulos se etiquetan SOLO con clases (badge CSS ::before): los tests
     exigen que #niveles tenga exactamente NIVELES.length hijos, así que no se
     pueden meter separadores ni fragmentos como hijos adicionales. */
  NIVELES.forEach((nv, i) => {
    const btn = document.createElement('button');
    btn.className = 'chip-nivel';
    if (i === 0 || capituloDeNivel(i) !== capituloDeNivel(i - 1)) {
      btn.classList.add('chip--cap-inicio', `chip--cap-${capituloDeNivel(i)}`);
    }
    const desbloqueado = estado.desbloquearTodo || nv.id <= estado.progreso + 1;
    const superado = nv.id <= estado.progreso;
    if (i === estado.nivelActual) btn.classList.add('activo');
    if (superado) btn.classList.add('superado');
    if (!desbloqueado) btn.classList.add('bloqueado');
    btn.disabled = !desbloqueado;
    btn.innerHTML = `<span class="chip-num">${superado ? '✓' : nv.id}</span> ${nv.nombre}`;
    btn.title = desbloqueado ? nv.concepto : 'Completa la misión anterior para desbloquearla';
    btn.addEventListener('click', () => seleccionarNivel(i));
    contNiveles.appendChild(btn);
  });
}

function seleccionarNivel(i) {
  estado.nivelActual = i;
  estado.anim = null;
  estado.efectos = [];
  estado.finalizado = false;
  actualizarBotonEjecutar(); // clave: re-habilita Ejecutar y oculta Parar aunque hubiera animación en curso
  ocultarOverlay();

  const nv = NIVELES[i];
  $('#mision-nombre').textContent = `${nv.id}. ${nv.nombre}`;
  $('#mision-concepto').textContent = nv.concepto;
  $('#mision-objetivo').textContent = nv.objetivo;
  $('#mision-pista').textContent = nv.pista;
  $('#pista-detalle').open = false;
  $('#btn-pista').setAttribute('aria-expanded', 'false');

  // Panel de teoría: solo los niveles del Capítulo 2 llevan teoria
  const zonaTeoria = $('#teoria-zona');
  $('#teoria-detalle').open = false;
  $('#btn-teoria').setAttribute('aria-expanded', 'false');
  if (nv.teoria) {
    zonaTeoria.classList.remove('oculto');
    $('#teoria-titulo').textContent = nv.teoria.titulo;
    $('#teoria-texto').textContent = nv.teoria.texto;
    $('#teoria-ejemplo').textContent = nv.teoria.ejemplo;
  } else {
    zonaTeoria.classList.add('oculto');
  }

  // Borrador por nivel: si el jugador ya había escrito algo aquí, se restaura;
  // si no, se carga la plantilla del nivel.
  const borrador = leerBorrador(nv.id);
  editor.value = borrador != null ? borrador : nv.plantilla;
  actualizarGutter();
  ocultarAutocompletar();
  // Refresca el panel de ayuda con el capítulo del nuevo nivel
  // (conserva lo que el jugador tenga escrito en el buscador)
  const campoBuscar = $('#ayuda-buscar');
  construirAyuda(campoBuscar ? campoBuscar.value : '');
  estado.sim = new Simulacion({ ...nv.nivel, requisito: nv.requisito });
  estado.vis = visInicial(estado.sim);
  // Invalida el snapshot inicial al cambiar de nivel: una restauración futura
  // nunca puede usar el snapshot de otro nivel (se reasigna en cada ejecutar()).
  estado.visInicio = null;
  actualizarHud();
  consolaLimpiar();
  consolaLinea(`Misión ${nv.id}: ${nv.nombre}. Escribe tu código y pulsa ▶ Ejecutar (Ctrl+Enter).`, 'sistema');
  construirPestanas();
  dibujar();
}

/* ---------------- Botones de la misión ---------------- */

$('#btn-pista').addEventListener('click', () => {
  const detalles = $('#pista-detalle');
  detalles.open = !detalles.open;
  $('#btn-pista').setAttribute('aria-expanded', String(detalles.open));
});

$('#btn-teoria').addEventListener('click', () => {
  const detalles = $('#teoria-detalle');
  detalles.open = !detalles.open;
  $('#btn-teoria').setAttribute('aria-expanded', String(detalles.open));
});

$('#btn-teoria-ejemplo').addEventListener('click', () => {
  const nv = NIVELES[estado.nivelActual];
  if (!nv.teoria) return;
  editor.value = nv.teoria.ejemplo;
  actualizarGutter();
  guardarBorrador(); // asignar .value no dispara `input`: persistir el borrador
  consolaLinea('Ejemplo cargado en el editor. Ejecútalo para ver qué hace (no resuelve la misión).', 'sistema');
});

$('#btn-restablecer').addEventListener('click', () => {
  editor.value = NIVELES[estado.nivelActual].plantilla;
  actualizarGutter();
  guardarBorrador(); // el restablecimiento debe prevalecer sobre un borrador viejo
  consolaLinea('Código restablecido a la plantilla.', 'sistema');
});

$('#btn-solucion').addEventListener('click', () => {
  editor.value = NIVELES[estado.nivelActual].solucion;
  actualizarGutter();
  guardarBorrador(); // asignar .value no dispara `input`: persistir el borrador
  consolaLinea('Solución cargada en el editor. ¡Estúdiala y pruébala!', 'sistema');
});

/* ---------------- Modo test (debug) y reinicio de progreso ---------------- */

/* #btn-debug alterna estado.desbloquearTodo (solo sesión, no se persiste):
   con él activo, construirPestanas desbloquea todos los niveles. */
function actualizarBotonDebug() {
  const btn = $('#btn-debug');
  const activo = estado.desbloquearTodo;
  btn.textContent = activo ? '🔓 Todo desbloqueado' : '🔒 Progresión normal';
  btn.title = activo
    ? 'Modo test activo: pulsa para volver a la progresión normal'
    : 'Progresión normal: pulsa para desbloquear todos los niveles (modo test)';
  if (activo) btn.classList.add('activo');
  else btn.classList.remove('activo');
  btn.setAttribute('aria-pressed', String(activo));
}

$('#btn-debug').addEventListener('click', () => {
  estado.desbloquearTodo = !estado.desbloquearTodo;
  actualizarBotonDebug();
  construirPestanas();
  consolaLinea(estado.desbloquearTodo
    ? 'Modo test: todos los niveles desbloqueados.'
    : 'Modo test desactivado: progresión normal.', 'sistema');
});

function borrarProgreso() {
  estado.progreso = 0;
  guardarProgreso(); // escribe '0': equivalente a removeItem y compatible con el stub de test
  estado.desbloquearTodo = false;
  actualizarBotonDebug();
  ocultarOverlay();
  seleccionarNivel(0); // reconstruye chips y recarga la misión 1 con todo bloqueado
  consolaLinea('Progreso borrado: empiezas de cero con todo bloqueado.', 'sistema');
}

$('#btn-reset-progreso').addEventListener('click', () => {
  mostrarOverlay({
    titulo: '¿Borrar todo el progreso?',
    mensaje: 'Se borrará el progreso guardado y volverás al nivel 1 con todo bloqueado. Esta acción no se puede deshacer.',
    clase: 'fallo',
    botones: [
      ['Sí, borrar', () => borrarProgreso()],
      ['Cancelar', () => ocultarOverlay(), true],
    ],
  });
});

/* ---------------- Sonido: síntesis Web Audio (sin archivos) ---------------- */

/* Motor de sonido sintetizado: ningún archivo de audio, todo se genera con
   osciladores. El AudioContext se crea de forma perezosa en el primer gesto
   del usuario (click/keydown) o en la primera ejecución, y se reanuda si el
   navegador lo deja en «suspended». Si el navegador no tiene AudioContext
   (o algo falla), el juego sigue funcionando: sonar() es decorativo y nunca
   lanza. Entrada única: sonar(nombre). */

const audio = {
  ctx: null,
  habilitado: false,               // true tras el primer gesto/ejecución
  silencioso: (() => {
    try { return localStorage.getItem(CLAVE_SONIDO) === '1'; } catch { return false; }
  })(),
};

function guardarSilencio() {
  try { localStorage.setItem(CLAVE_SONIDO, audio.silencioso ? '1' : '0'); } catch { /* sin persistencia */ }
}

function reanudarAudio() {
  if (audio.ctx && audio.ctx.state === 'suspended' && audio.ctx.resume) {
    try {
      const p = audio.ctx.resume();
      if (p && p.catch) p.catch(() => { /* decorativo */ });
    } catch { /* decorativo */ }
  }
}

function habilitarAudio() {
  if (audio.habilitado) return;
  audio.habilitado = true;
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (Ctor) audio.ctx = new Ctor();
  } catch { audio.ctx = null; }
  reanudarAudio();
}

/* Nota breve con caída exponencial hacia un valor > 0 (rampa a 0 exacto es
   inválido en Web Audio y provoca clics). Volúmenes bajos y duraciones cortas:
   el sonido acompaña, no invade. */
function nota(ctx, o) {
  const t0 = ctx.currentTime + (o.atraso || 0);
  const dur = o.dur;
  const osc = ctx.createOscillator();
  const gan = ctx.createGain();
  osc.type = o.tipo || 'sine';
  osc.frequency.setValueAtTime(o.freq, t0);
  if (o.freqFin) osc.frequency.exponentialRampToValueAtTime(o.freqFin, t0 + dur);
  gan.gain.setValueAtTime(o.vol, t0);
  gan.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(gan);
  gan.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

/* Catálogo de eventos sonoros. Cada receta es pura síntesis; si se añade un
   evento nuevo, basta con registrarlo aquí y llamar a sonar('nombre'). */
const TONOS = {
  motor:    (c) => nota(c, { tipo: 'sawtooth', freq: 110, freqFin: 70, dur: 0.12, vol: 0.05 }),
  minar:    (c) => nota(c, { tipo: 'triangle', freq: 660, freqFin: 990, dur: 0.13, vol: 0.09 }),
  disparo:  (c) => nota(c, { tipo: 'square', freq: 880, freqFin: 220, dur: 0.15, vol: 0.06 }),
  error:    (c) => {
    nota(c, { tipo: 'square', freq: 165, freqFin: 82, dur: 0.3, vol: 0.09 });
    nota(c, { tipo: 'square', freq: 110, freqFin: 55, dur: 0.3, vol: 0.05, atraso: 0.05 });
  },
  victoria: (c) => { [523, 659, 784].forEach((f, i) => nota(c, { tipo: 'triangle', freq: f, dur: 0.12, vol: 0.08, atraso: i * 0.11 })); },
  mision:   (c) => { [523, 659, 784, 1047].forEach((f, i) => nota(c, { tipo: 'triangle', freq: f, dur: 0.18, vol: 0.09, atraso: i * 0.13 })); },
  clic:     (c) => nota(c, { tipo: 'sine', freq: 880, dur: 0.06, vol: 0.06 }),
};

function sonar(nombre) {
  if (audio.silencioso || !audio.habilitado || !audio.ctx) return;
  const receta = TONOS[nombre];
  if (!receta) return;
  reanudarAudio();
  try { receta(audio.ctx); } catch { /* el audio es decorativo: nunca rompe el juego */ }
}

function actualizarBotonSonido() {
  const btn = $('#btn-sonido');
  const mudo = audio.silencioso;
  const accion = mudo ? 'Activar sonido' : 'Silenciar';
  btn.textContent = mudo ? '🔇 Silencio' : '🔊 Sonido';
  btn.title = accion;
  btn.setAttribute('aria-label', accion);
}

function alternarSonido() {
  habilitarAudio(); // el propio click es un gesto válido para crear el contexto
  audio.silencioso = !audio.silencioso;
  guardarSilencio();
  actualizarBotonSonido();
  if (!audio.silencioso) sonar('clic'); // feedback de que el sonido ha vuelto
}

$('#btn-sonido').addEventListener('click', alternarSonido);
window.addEventListener('click', habilitarAudio);
window.addEventListener('keydown', habilitarAudio);

/* ---------------- Velocidad de animación ---------------- */

document.querySelectorAll('.btn-velocidad').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.btn-velocidad').forEach((b) => b.classList.remove('activo'));
    btn.classList.add('activo');
    estado.velocidad = parseInt(btn.dataset.ms, 10);
  });
});

/* ---------------- Overlay de resultado ---------------- */

const overlay = $('#overlay');

function mostrarOverlay({ titulo, mensaje, clase, botones }) {
  $('#overlay-titulo').textContent = titulo;
  $('#overlay-mensaje').textContent = mensaje;
  overlay.className = 'overlay visible ' + (clase || '');
  const zona = $('#overlay-botones');
  zona.innerHTML = '';
  botones.forEach(([texto, accion, principal]) => {
    const b = document.createElement('button');
    b.textContent = texto;
    b.className = 'btn' + (principal ? ' btn-primario' : '');
    b.addEventListener('click', accion);
    zona.appendChild(b);
  });
}

function ocultarOverlay() {
  overlay.className = 'overlay';
}

/* ---------------- Panel de ayuda ---------------- */

/* Cada entrada lleva `cap` (capítulo en el que se enseña: se usa para la
   insignia «nuevo en el capítulo») y `ejemplo` opcional (código Python
   válido, comentado en español, que se muestra u oculta con «Ver ejemplo»). */
const AYUDA = [
  {
    titulo: 'Pilotar la nave',
    entradas: [
      { firma: 'avanza()', cap: 1, ejemplo: 'avanza()  # avanza una casilla\navanza()', desc: 'Avanza la nave una casilla hacia donde mira. Si hay una estrella la recoge (bonus); si hay una roca, choca.' },
      { firma: 'gira_derecha()', cap: 1, ejemplo: 'gira_derecha()\ngira_derecha()  # dos giros = media vuelta', desc: 'Gira la nave 90° hacia la derecha.' },
      { firma: 'gira_izquierda()', cap: 1, ejemplo: 'gira_izquierda()\nprint(dirigimiento())', desc: 'Gira la nave 90° hacia la izquierda.' },
      { firma: 'disparar()', cap: 1, ejemplo: 'if hay_roca():\n    disparar()  # destruye la roca de delante', desc: 'Destruye la roca de la casilla de delante. Devuelve True si impactó una roca, False si no.' },
      { firma: 'minar()', cap: 2, ejemplo: 'pos = minar()  # extrae la estrella\nprint(pos)', desc: 'Extrae la estrella de la casilla de delante sin mover la nave: suma 1 de mineral y devuelve su posición [x, y].' },
      { firma: 'construir()', cap: 2, ejemplo: 'minar()\nconstruir()  # necesita mineral suficiente', desc: 'Construye la obra del nivel si la nave está encima y hay mineral suficiente; descuenta su coste.' },
      { firma: 'hablar("texto")', cap: 2, ejemplo: 'hablar("¡He llegado a la base!")', desc: 'La Estela-1 dice «texto» en la consola. Necesita un texto entre comillas.' }
    ]
  },
  {
    titulo: 'Sensores',
    entradas: [
      { firma: 'hay_roca()', cap: 1, ejemplo: 'while not hay_roca():\n    avanza()', desc: 'True si hay una roca en la casilla de delante (fuera de los límites también cuenta como roca).' },
      { firma: 'hay_estrella()', cap: 1, ejemplo: 'if hay_estrella():\n    hablar("¡Una estrella!")', desc: 'True si hay una estrella en la casilla de delante.' },
      { firma: 'hay_meta()', cap: 1, ejemplo: 'if hay_meta():\n    hablar("¡Es esta!")', desc: 'True si la base (meta) está en la casilla de delante.' },
      { firma: 'posicion()', cap: 1, ejemplo: 'print(posicion())', desc: 'Posición actual de la nave, como lista [x, y].' },
      { firma: 'dirigimiento()', cap: 1, ejemplo: 'print(dirigimiento())', desc: 'Rumbo actual en texto: «derecha», «abajo», «izquierda» o «arriba».' }
    ]
  },
  {
    titulo: 'Funciones de Python',
    entradas: [
      { firma: 'print(...)', cap: 1, ejemplo: 'print("Hola, Órbita Py")', desc: 'Muestra valores por la consola.' },
      { firma: 'tipo(valor)', cap: 2, ejemplo: 'tipo(7)\ntipo("siete")', desc: 'Muestra en la consola el tipo de valor con su nombre Python: int, float, str, bool, list, dict…' },
      { firma: 'range(n), range(a, b), range(a, b, paso)', cap: 1, ejemplo: 'for i in range(3):\n    avanza()', desc: 'Secuencia de números enteros de a a b.' },
      { firma: 'len(x)', cap: 2, ejemplo: 'print(len([1, 2, 3]))', desc: 'Longitud de un texto, una lista o un diccionario.' },
      { firma: 'int(x)', cap: 1, ejemplo: 'print(int(3.9))', desc: 'Convierte a número entero.' },
      { firma: 'float(x)', cap: 1, ejemplo: 'print(float(3))', desc: 'Convierte a número decimal.' },
      { firma: 'str(x)', cap: 1, ejemplo: 'print(str(42) + "!")', desc: 'Convierte a texto.' },
      { firma: 'abs(n)', cap: 1, ejemplo: 'print(abs(-5))', desc: 'Valor absoluto de n.' },
      { firma: 'min(...), max(...)', cap: 1, ejemplo: 'print(min(4, 9), max(4, 9))', desc: 'Mínimo / máximo entre varios números.' }
    ]
  },
  {
    titulo: 'Lenguaje',
    entradas: [
      { firma: 'Operadores', cap: 1, ejemplo: 'n = 2\nn += 3  # asignación compuesta (cap. 2)', desc: 'Aritméticos + - * / // %; comparación == != < > <= >=; lógicos and or not; asignación compuesta += -= *= /=.' },
      { firma: 'for i in ...:', cap: 1, ejemplo: 'for i in range(3):\n    avanza()', desc: 'Repite sobre un range, una lista, un diccionario (sus claves) o un texto.' },
      { firma: 'while condicion:', cap: 1, ejemplo: 'while hay_roca():\n    gira_derecha()  # esquiva la roca', desc: 'Repite mientras la condición sea verdadera.' },
      { firma: 'if / elif / else', cap: 1, ejemplo: 'if hay_roca():\n    disparar()\nelse:\n    avanza()', desc: 'Ramas condicionales.' },
      { firma: 'break / continue', cap: 2, ejemplo: 'for i in range(5):\n    if hay_roca():\n        break  # corta el bucle', desc: 'Sale del bucle / salta a la siguiente vuelta.' },
      { firma: 'def nombre(param): … return valor … global var', cap: 1, ejemplo: 'def volar():\n    avanza()\n    avanza()\nvolar()', desc: 'Define funciones, devuelve un valor y permite usar variables globales.' },
      { firma: 'Listas [1, 2, 3]', cap: 2, ejemplo: 'puntos = [3, 1, 4]\nprint(puntos[-1])', desc: 'Agrupan valores; admiten índices negativos (lista[-1] es el último) y los operadores in / not in.' },
      { firma: 'Diccionarios {"clave": valor}', cap: 2, ejemplo: 'd = {"a": 1}\nprint(d["a"])', desc: 'Pares clave/valor; se accede con d["clave"].' }
    ]
  }
];

const ayudaOverlay = $('#ayuda-overlay');

/* minúsculas y sin acentos, para que «disparar» encuentre «Disparar…» y
   «roca» encuentre «Roca» en el buscador */
function normalizarTexto(t) {
  return String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function escaparHTML(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* Renderiza el panel; con `filtro` deja solo las entradas cuyo firma+desc
   contengan el texto. Las categorías sin coincidencias no se pintan. */
function construirAyuda(filtro) {
  const capitulo = capituloDeNivel(estado.nivelActual);
  const q = filtro ? normalizarTexto(filtro) : '';
  let contadorEjemplos = 0;
  let html = '';
  AYUDA.forEach((cat) => {
    const entradas = cat.entradas.filter(
      (e) => !q || normalizarTexto(e.firma + ' ' + e.desc).includes(q));
    if (!entradas.length) return;
    html += '<section class="ayuda-categoria">';
    html += '<h3 class="ayuda-categoria-titulo">' + cat.titulo + '</h3>';
    html += '<ul class="ayuda-lista">';
    entradas.forEach((e) => {
      html += '<li class="ayuda-entrada">';
      if (e.cap === capitulo) {
        html += '<span class="ayuda-nuevo">nuevo en el capítulo ' + e.cap + '</span>';
      }
      html += '<code>' + escaparHTML(e.firma) + '</code><span>' + escaparHTML(e.desc) + '</span>';
      if (e.ejemplo) {
        html += '<button class="ayuda-ejemplo-btn" id="ayuda-ej-' + contadorEjemplos + '" type="button">Ver ejemplo</button>';
        html += '<pre class="ayuda-ejemplo oculto" id="ayuda-ej-pre-' + contadorEjemplos + '">' + escaparHTML(e.ejemplo) + '</pre>';
        contadorEjemplos++;
      }
      html += '</li>';
    });
    html += '</ul></section>';
  });
  if (!html) {
    html = '<p class="ayuda-vacio">Sin resultados para «' + escaparHTML(filtro) + '».</p>';
  }
  $('#ayuda-cuerpo').innerHTML = html;
  /* los botones de ejemplo se enganchan DESPUÉS de asignar el innerHTML */
  for (let i = 0; i < contadorEjemplos; i++) {
    const b = $('#ayuda-ej-' + i);
    if (b) b.addEventListener('click', conmutarEjemplo(i));
  }
}

/* Conmuta la visibilidad del <pre> con el código del ejemplo (className,
   sin classList, para no depender del DOM real) */
function conmutarEjemplo(i) {
  return () => {
    const pre = $('#ayuda-ej-pre-' + i);
    if (!pre) return;
    pre.className = pre.className.includes('oculto') ? 'ayuda-ejemplo' : 'ayuda-ejemplo oculto';
  };
}

function mostrarAyuda() {
  const buscar = $('#ayuda-buscar');
  if (buscar) buscar.value = ''; // estado limpio: sin filtro
  construirAyuda();
  ayudaOverlay.className = 'overlay visible';
  const b = $('#ayuda-buscar');
  if (b && b.focus) b.focus();
}

function ocultarAyuda() {
  ayudaOverlay.className = 'overlay';
  const ed = $('#editor');
  if (ed && ed.focus) ed.focus(); // devuelve el foco al editor al cerrar
}

/* ---------------- Autocompletado del editor ---------------- */

const PALABRAS_CLAVE = ['for', 'while', 'if', 'elif', 'else', 'def', 'return',
  'break', 'continue', 'in', 'not', 'and', 'or', 'global', 'True', 'False', 'None'];

/* Nombres de función derivados de AYUDA (fuente de verdad única): todas las
   llamadas reales de cada firma (una firma puede listar varias, p. ej.
   «min(...), max(...)»), sin duplicados, + las palabras clave del lenguaje
   que soporta el intérprete. Los esquemas de sintaxis («def nombre(param)»)
   no son llamadas, así que se descartan. */
const PALABRAS_AUTOCOMPLETAR = (() => {
  const nombres = [];
  AYUDA.forEach((cat) => cat.entradas.forEach((e) => {
    // cada firma puede listar varias llamadas: «min(...), max(...)»
    const re = /([A-Za-z_]\w*)\s*\(/g;
    let m;
    while ((m = re.exec(e.firma)) !== null) {
      if (m[1] === 'nombre') continue; // «def nombre(param)» es un esquema, no una llamada
      if (nombres.indexOf(m[1]) === -1) nombres.push(m[1]);
    }
  }));
  return nombres.concat(PALABRAS_CLAVE);
})();

const autocompletar = $('#autocompletar');
let opcionesAC = []; // opciones pintadas ahora mismo
let selAC = 0;       // índice de la opción seleccionada

function autocompleteVisible() {
  return autocompletar.className.indexOf('oculto') === -1;
}

function ocultarAutocompletar() {
  autocompletar.className = 'autocompletar oculto';
  opcionesAC = [];
  selAC = 0;
}

/* Palabra bajo el cursor desde el inicio de la línea (mismo patrón que el
   autoindentado del Enter) */
function palabraActual() {
  const texto = editor.value || '';
  const cursor = typeof editor.selectionStart === 'number' ? editor.selectionStart : texto.length;
  const inicioLinea = texto.lastIndexOf('\n', cursor - 1) + 1;
  const m = texto.slice(inicioLinea, cursor).match(/\w+$/);
  return m ? m[0] : '';
}

function actualizarAutocompletar() {
  const palabra = palabraActual();
  if (!palabra) { ocultarAutocompletar(); return; }
  const bajo = palabra.toLowerCase();
  opcionesAC = PALABRAS_AUTOCOMPLETAR
    .filter((p) => p.toLowerCase().indexOf(bajo) === 0)
    .slice(0, 6);
  if (!opcionesAC.length) { ocultarAutocompletar(); return; }
  selAC = 0;
  let html = '';
  opcionesAC.forEach((p, i) => {
    html += `<div class="autocompletar-opcion${i === 0 ? ' seleccionada' : ''}" id="autocompletar-${i}" role="option">${p}</div>`;
  });
  autocompletar.innerHTML = html;
  autocompletar.className = 'autocompletar';
}

function moverSeleccionAC(paso) {
  const anterior = $('#autocompletar-' + selAC);
  selAC = (selAC + paso + opcionesAC.length) % opcionesAC.length;
  const nueva = $('#autocompletar-' + selAC);
  if (anterior) anterior.className = 'autocompletar-opcion';
  if (nueva) nueva.className = 'autocompletar-opcion seleccionada';
}

/* Sustituye la palabra actual por la opción elegida */
function aceptarAutocompletar(i) {
  const palabra = opcionesAC[i];
  if (palabra == null) return;
  const texto = editor.value || '';
  const cursor = typeof editor.selectionStart === 'number' ? editor.selectionStart : texto.length;
  const inicio = cursor - palabraActual().length;
  editor.setRangeText(palabra, inicio, cursor, 'end');
  ocultarAutocompletar();
  actualizarGutter();
  guardarBorrador(); // setRangeText NO dispara el evento `input`: persistir el borrador a mano
}

/* Ratón: listener sobre el contenedor (sobrevive a los innerHTML); un
   re-render solo destruye los hijos, no los listeners del padre. */
autocompletar.addEventListener('click', (e) => {
  const id = e && e.target && e.target.id ? String(e.target.id) : '';
  const m = id.match(/^autocompletar-(\d+)$/);
  if (m) aceptarAutocompletar(parseInt(m[1], 10));
});

/* ---------------- Lienzo y dibujo ---------------- */

const lienzo = $('#lienzo');
const panelVuelo = $('.panel-vuelo'); // contenedor del canvas (HUD + lienzo + leyenda): objetivo del scroll al ejecutar
const ctx = lienzo.getContext('2d');
const motionOK = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function configurarCanvas() {
  const ancho = 16 * CELDA;
  const alto = 12 * CELDA;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  lienzo.width = ancho * dpr;
  lienzo.height = alto * dpr;
  lienzo.style.aspectRatio = `${ancho} / ${alto}`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

let windowResizeTemporizador = null;
window.addEventListener('resize', () => {
  clearTimeout(windowResizeTemporizador);
  windowResizeTemporizador = setTimeout(() => {
    if (esMovil()) {
      controlPrincipal.style.gridTemplateColumns = ''; // en móvil el ancho es automático (1 columna)
    } else {
      fijarAnchoIzq(anchoIzq); // re-clampa el ancho al viewport nuevo
    }
    configurarCanvas();
    dibujar();
  }, 150);
});

/* ---------------- Divisor: redimensionar la columna izquierda ---------------- */

/* Misión + Código forman la columna izquierda vertical; un divisor arrastrable
   la separa del lienzo. El ancho es estado de sesión (NO se persiste) y se
   aplica como grid-template-columns inline sobre .control (mantiene el CSS
   responsive sin fighting con media queries). En móvil (≤980px) el divisor se
   oculta y el ancho vuelve a ser automático. */

const controlPrincipal = $('.control');
const divisor = $('#divisor');
const consultaMovil = window.matchMedia('(max-width: 980px)');

const ANCHO_MIN = 320;      // px: mínimo de la columna izquierda
const ANCHO_INICIAL = 420;  // px: coincide con el CSS por defecto de .control
const ANCHO_MAX = 680;      // px: tope absoluto (el viewport limita además al 60%)
const PASO_TECLADO = 16;    // px por pulsación de ← / →

let anchoIzq = ANCHO_INICIAL;
let arrastreActivo = false;
let arrastreInicioX = 0;
let arrastreInicioAncho = 0;
let anchoPendiente = 0;
let rafPendiente = false;

function esMovil() { return consultaMovil.matches; }

function anchoMaximo() {
  return Math.max(ANCHO_MIN, Math.min(ANCHO_MAX, Math.floor((window.innerWidth || 1280) * 0.6)));
}

function fijarAnchoIzq(px) {
  anchoIzq = Math.max(ANCHO_MIN, Math.min(Math.round(px), anchoMaximo()));
  controlPrincipal.style.gridTemplateColumns = `${anchoIzq}px 0 minmax(0, 1fr)`;
}

function redimensionar() {
  configurarCanvas();
  dibujar();
}

/* Limpieza compartida del arrastre: la usan pointerup Y pointercancel (el
   navegador cancela el puntero en gestos del sistema o palm rejection y en
   ese caso pointerup nunca llega; sin esto arrastreActivo quedaría true y
   los moves en hover redimensionarían sin botón pulsado). */
function finalizarArrastre() {
  if (!arrastreActivo) return;
  arrastreActivo = false;
  controlPrincipal.classList.remove('resizando');
  divisor.classList.remove('activo');
  // Si quedaba un rAF pendiente, aplicará el último ancho al vuelo: el
  // resultado final es el correcto sin necesidad de cancelar nada.
}

divisor.addEventListener('pointerdown', (e) => {
  if (esMovil() || e.button > 0) return; // solo botón primario y fuera de móvil
  if (arrastreActivo) return;            // un segundo puntero no secuestra el arrastre
  e.preventDefault();
  arrastreActivo = true;
  arrastreInicioX = e.clientX;
  arrastreInicioAncho = anchoIzq;
  anchoPendiente = anchoIzq;
  controlPrincipal.classList.add('resizando');
  divisor.classList.add('activo');
  if (typeof divisor.setPointerCapture === 'function' && e.pointerId != null) {
    try { divisor.setPointerCapture(e.pointerId); } catch { /* sin captura disponible */ }
  }
});

/* Los listeners de window viven toda la sesión y se activan con el flag
   (así no hace falta removeEventListener). El ancho se aplica con throttle
   por requestAnimationFrame. */
window.addEventListener('pointermove', (e) => {
  if (!arrastreActivo) return;
  // Defensa: si el puntero ya no está pulsado, no redimensionar. Solo se
  // aplica a punteros no táctiles: en táctil `buttons` puede venir a 0
  // durante el movimiento y el gesto real sería legítimo.
  if (e.pointerType !== 'touch' && e.buttons != null && e.buttons === 0) return;
  anchoPendiente = arrastreInicioAncho + (e.clientX - arrastreInicioX);
  if (!rafPendiente) {
    rafPendiente = true;
    requestAnimationFrame(() => {
      rafPendiente = false;
      fijarAnchoIzq(anchoPendiente);
      redimensionar();
    });
  }
});

window.addEventListener('pointerup', finalizarArrastre);
window.addEventListener('pointercancel', finalizarArrastre);

divisor.addEventListener('keydown', (e) => {
  if (esMovil()) return;
  let nuevo = null;
  if (e.key === 'ArrowLeft') nuevo = anchoIzq - PASO_TECLADO;
  else if (e.key === 'ArrowRight') nuevo = anchoIzq + PASO_TECLADO;
  else if (e.key === 'Home') nuevo = ANCHO_MIN;
  else if (e.key === 'End') nuevo = anchoMaximo();
  if (nuevo != null) {
    e.preventDefault();
    fijarAnchoIzq(nuevo);
    redimensionar();
  }
});

/* ---------------- HUD de mineral ---------------- */

/* Visible solo en niveles con obra o con requisito de recursos (Capítulo 2).
   El valor se anima en siguienteTick con los ticks de minar()/construir(). */
function actualizarHud() {
  const hud = $('#hud');
  const vis = estado.vis;
  const nv = NIVELES[estado.nivelActual];
  const relevante = vis && vis.obra;
  const pideRecursos = nv.requisito && nv.requisito.recursos !== undefined;
  if (!relevante && !pideRecursos) {
    hud.classList.add('oculto');
    return;
  }
  hud.classList.remove('oculto');
  $('#hud-recursos').textContent = String(vis ? vis.recursos : 0);
}

function hash2(x, y) {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263;
  h = ((h ^ (h >> 13)) * 1274126177) >>> 0;
  return h / 4294967295;
}

const centro = (cx, cy) => ({ x: cx * CELDA + CELDA / 2, y: cy * CELDA + CELDA / 2 });
const claveCelda = (x, y) => `${x},${y}`;
const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

function visInicial(sim) {
  return {
    nave: { x: sim.nave.x, y: sim.nave.y, ang: DIR_A_ANG[sim.nave.dir] },
    rocas: new Set(sim.rocas),
    estrellas: new Set(sim.estrellas),
    meta: { x: sim.meta.x, y: sim.meta.y },
    obra: sim.obra ? { x: sim.obra.x, y: sim.obra.y, coste: sim.obra.coste } : null,
    construido: false,
    recursos: 0, // se anima con los ticks de minar()/construir() (HUD de mineral)
  };
}

/* Posición y ángulo dibujados de la nave (tiene en cuenta la animación) */
function estadoNaveVisual(agora) {
  const vis = estado.vis;
  const anim = estado.anim;
  const inicial = centro(vis.nave.x, vis.nave.y);
  let x = inicial.x, y = inicial.y, ang = vis.nave.ang;
  if (anim && anim.i >= 0 && anim.i < anim.ticks.length) {
    const tk = anim.ticks[anim.i];
    const p = ease(Math.min(1, Math.max(0, (agora - anim.t0) / anim.dur)));
    if (tk.tipo === 'mover') {
      const a = centro(tk.desde.x, tk.desde.y);
      const b = centro(tk.hasta.x, tk.hasta.y);
      x = a.x + (b.x - a.x) * p;
      y = a.y + (b.y - a.y) * p;
    } else if (tk.tipo === 'girar') {
      ang = anim.angDesde + anim.angDelta * p;
    } else if (tk.tipo === 'choque') {
      const a = centro(tk.desde.x, tk.desde.y);
      const c = centro(Math.min(15.5, Math.max(0.5, tk.celda.x)), Math.min(11.5, Math.max(0.5, tk.celda.y)));
      const empuje = Math.sin(Math.min(1, p * 1.6) * Math.PI) * CELDA * 0.3;
      const d = DIRS[tk.dir];
      x = a.x + d.dx * empuje;
      y = a.y + d.dy * empuje;
    }
  }
  return { x, y, ang };
}

function dibujarFondo(agora) {
  const W = 16 * CELDA, H = 12 * CELDA;
  ctx.fillStyle = '#050a16';
  ctx.fillRect(0, 0, W, H);

  // Nebulosas suaves
  const nebulosa = (cx, cy, r, color) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  };
  nebulosa(W * 0.2, H * 0.25, 260, 'rgba(90,60,180,0.10)');
  nebulosa(W * 0.85, H * 0.8, 300, 'rgba(30,120,160,0.08)');

  // Polvo de estrellas (determinista)
  for (let i = 0; i < 70; i++) {
    const sx = hash2(i, 7) * W;
    const sy = hash2(i, 31) * H;
    const brillo = 0.15 + hash2(i, 97) * 0.4;
    const parpadeo = motionOK ? 0.75 + 0.25 * Math.sin(agora / 900 + i * 2.4) : 1;
    ctx.fillStyle = `rgba(200,220,255,${(brillo * parpadeo).toFixed(3)})`;
    ctx.fillRect(sx, sy, hash2(i, 3) > 0.85 ? 2 : 1, hash2(i, 3) > 0.85 ? 2 : 1);
  }

  // Rejilla
  ctx.strokeStyle = 'rgba(110,150,255,0.055)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 1; x < 16; x++) { ctx.moveTo(x * CELDA, 0); ctx.lineTo(x * CELDA, H); }
  for (let y = 1; y < 12; y++) { ctx.moveTo(0, y * CELDA); ctx.lineTo(W, y * CELDA); }
  ctx.stroke();

  // Marco
  ctx.strokeStyle = 'rgba(53,224,255,0.25)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, W - 2, H - 2);
}

function dibujarRoca(cx, cy) {
  const { x, y } = centro(cx, cy);
  const semilla = hash2(cx, cy);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(semilla * Math.PI * 2);
  ctx.beginPath();
  const puntos = 8;
  for (let i = 0; i < puntos; i++) {
    const ang = (i / puntos) * Math.PI * 2;
    const r = CELDA * (0.30 + 0.11 * hash2(cx * 13 + i, cy * 7 + i * 3));
    const px = Math.cos(ang) * r;
    const py = Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  const g = ctx.createLinearGradient(-CELDA / 2, -CELDA / 2, CELDA / 2, CELDA / 2);
  g.addColorStop(0, '#5d6478');
  g.addColorStop(1, '#343a4d');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = 'rgba(20,24,36,0.9)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // Cráteres
  ctx.fillStyle = 'rgba(20,24,36,0.45)';
  ctx.beginPath();
  ctx.arc(-CELDA * 0.08, CELDA * 0.05, CELDA * 0.07, 0, Math.PI * 2);
  ctx.arc(CELDA * 0.1, -CELDA * 0.08, CELDA * 0.05, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function dibujarEstrella(cx, cy, agora) {
  const { x, y } = centro(cx, cy);
  const fase = hash2(cx, cy) * 6.28;
  const pulso = motionOK ? 1 + 0.14 * Math.sin(agora / 320 + fase) : 1;
  const r = CELDA * 0.20 * pulso;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(agora / 4000 + fase);
  ctx.shadowColor = '#ffc857';
  ctx.shadowBlur = 12;
  ctx.fillStyle = '#ffc857';
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2;
    const rad = i % 2 === 0 ? r : r * 0.42;
    const px = Math.cos(ang) * rad;
    const py = Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/* Obra reconstruible (Capítulo 2): contorno ámbar punteado con el coste;
   una vez construida, relleno verde con check. */
function dibujarObra(agora) {
  const obra = estado.vis.obra;
  if (!obra) return;
  const { x, y } = centro(obra.x, obra.y);
  const construido = estado.vis.construido;
  const pulso = motionOK && !construido ? 1 + 0.06 * Math.sin(agora / 420) : 1;
  const lado = CELDA * 0.34 * pulso;
  ctx.save();
  ctx.translate(x, y);
  if (construido) {
    ctx.shadowColor = '#5dff9a';
    ctx.shadowBlur = 12;
    ctx.strokeStyle = '#5dff9a';
    ctx.fillStyle = 'rgba(93,255,154,0.16)';
    ctx.lineWidth = 2;
    ctx.fillRect(-lado, -lado, lado * 2, lado * 2);
    ctx.strokeRect(-lado, -lado, lado * 2, lado * 2);
    ctx.beginPath();
    ctx.moveTo(-lado * 0.42, 0);
    ctx.lineTo(-lado * 0.08, lado * 0.38);
    ctx.lineTo(lado * 0.46, -lado * 0.36);
    ctx.stroke();
  } else {
    ctx.shadowColor = '#ffc857';
    ctx.shadowBlur = 8;
    ctx.strokeStyle = '#ffc857';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(-lado, -lado, lado * 2, lado * 2);
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffc857';
    ctx.font = `700 ${Math.round(CELDA * 0.24)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${obra.coste}◆`, 0, 1);
  }
  ctx.restore();
}

function dibujarMeta(cx, cy, agora) {
  const { x, y } = centro(cx, cy);
  const pulso = motionOK ? 1 + 0.08 * Math.sin(agora / 500) : 1;
  ctx.save();
  ctx.translate(x, y);
  ctx.shadowColor = '#35e0ff';
  ctx.shadowBlur = 14;
  ctx.strokeStyle = '#35e0ff';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(0, 0, CELDA * 0.30 * pulso, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, CELDA * 0.42 * pulso, agora / 1500, agora / 1500 + Math.PI * 1.2);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#35e0ff';
  ctx.beginPath();
  ctx.arc(0, 0, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function dibujarNave(px, py, ang, opciones) {
  const { flame = false, damage = 1 } = opciones || {};
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate((ang * Math.PI) / 180);
  if (flame && motionOK) {
    const flicker = 0.7 + 0.3 * Math.sin(performance.now() / 40);
    ctx.fillStyle = `rgba(255,150,60,${0.8 * flicker})`;
    ctx.beginPath();
    ctx.moveTo(-CELDA * 0.22, CELDA * 0.09);
    ctx.lineTo(-CELDA * (0.38 + 0.1 * flicker), 0);
    ctx.lineTo(-CELDA * 0.22, -CELDA * 0.09);
    ctx.closePath();
    ctx.fill();
  }
  ctx.shadowColor = damage < 1 ? '#ff5d73' : '#35e0ff';
  ctx.shadowBlur = 12;
  const g = ctx.createLinearGradient(-CELDA * 0.25, 0, CELDA * 0.32, 0);
  g.addColorStop(0, '#1899b8');
  g.addColorStop(1, damage < 1 ? '#ff8fa0' : '#9df3ff');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(CELDA * 0.32, 0);
  ctx.lineTo(-CELDA * 0.24, CELDA * 0.21);
  ctx.lineTo(-CELDA * 0.12, 0);
  ctx.lineTo(-CELDA * 0.24, -CELDA * 0.21);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(6,20,30,0.8)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#06283a';
  ctx.beginPath();
  ctx.arc(CELDA * 0.08, 0, CELDA * 0.06, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function dibujarEfectos(agora) {
  estado.efectos = estado.efectos.filter((e) => agora - e.t0 < e.dur);
  for (const e of estado.efectos) {
    const p = (agora - e.t0) / e.dur;
    const { x, y } = centro(e.x, e.y);
    if (e.tipo === 'chispa') {
      ctx.save();
      ctx.strokeStyle = `rgba(255,200,87,${1 - p})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, CELDA * (0.15 + 0.4 * p), 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2 + p * 2;
        const r = CELDA * 0.5 * p;
        ctx.fillStyle = `rgba(255,220,130,${1 - p})`;
        ctx.fillRect(x + Math.cos(ang) * r - 1.5, y + Math.sin(ang) * r - 1.5, 3, 3);
      }
      ctx.restore();
    } else if (e.tipo === 'explosion') {
      ctx.save();
      const r = CELDA * (0.2 + 0.55 * p);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255,240,180,${0.9 * (1 - p)})`);
      g.addColorStop(0.5, `rgba(255,120,60,${0.7 * (1 - p)})`);
      g.addColorStop(1, 'rgba(255,60,60,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + hash2(i, e.x) * 2;
        const d = CELDA * 0.7 * p;
        ctx.fillStyle = `rgba(255,170,90,${0.8 * (1 - p)})`;
        ctx.fillRect(x + Math.cos(ang) * d - 2, y + Math.sin(ang) * d - 2, 4, 4);
      }
      ctx.restore();
    }
  }
}

function dibujar(agora) {
  agora = agora || performance.now();
  const W = 16 * CELDA, H = 12 * CELDA;
  ctx.clearRect(0, 0, W, H);

  // Sacudida por choque
  let temblor = 0;
  const anim = estado.anim;
  if (anim && anim.i >= 0 && anim.ticks[anim.i] && anim.ticks[anim.i].tipo === 'choque' && motionOK) {
    const p = Math.min(1, (agora - anim.t0) / anim.dur);
    temblor = (1 - p) * 5;
  }
  ctx.save();
  if (temblor > 0) {
    ctx.translate((Math.random() - 0.5) * temblor * 2, (Math.random() - 0.5) * temblor * 2);
  }

  dibujarFondo(agora);
  dibujarMeta(estado.vis.meta.x, estado.vis.meta.y, agora);
  dibujarObra(agora);
  for (const k of estado.vis.rocas) {
    const [cx, cy] = k.split(',').map(Number);
    dibujarRoca(cx, cy);
  }
  for (const k of estado.vis.estrellas) {
    const [cx, cy] = k.split(',').map(Number);
    dibujarEstrella(cx, cy, agora);
  }

  // Láser durante un disparo
  if (anim && anim.i >= 0 && anim.ticks[anim.i] && anim.ticks[anim.i].tipo === 'disparo') {
    const tk = anim.ticks[anim.i];
    const p = Math.min(1, (agora - anim.t0) / anim.dur);
    const a = centro(tk.desde.x, tk.desde.y);
    const b = centro(tk.celda.x, tk.celda.y);
    const lx = a.x + (b.x - a.x) * Math.min(1, p * 1.8);
    const ly = a.y + (b.y - a.y) * Math.min(1, p * 1.8);
    ctx.save();
    ctx.shadowColor = '#5dff9a';
    ctx.shadowBlur = 10;
    ctx.strokeStyle = 'rgba(93,255,154,0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(lx, ly);
    ctx.stroke();
    ctx.fillStyle = '#d6ffe6';
    ctx.beginPath();
    ctx.arc(lx, ly, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  dibujarEfectos(agora);

  const nave = estadoNaveVisual(agora);
  const enMovimiento = anim && anim.i >= 0 && anim.ticks[anim.i] &&
    (anim.ticks[anim.i].tipo === 'mover');
  dibujarNave(nave.x, nave.y, nave.ang, { flame: enMovimiento });

  ctx.restore();
}

/* ---------------- Reproducción de la animación ---------------- */

function duracionTick(tk) {
  switch (tk.tipo) {
    case 'mover': return estado.velocidad;
    case 'girar': return estado.velocidad * 0.7;
    case 'disparo': return estado.velocidad + 160;
    case 'choque': return estado.velocidad + 380;
    case 'construir': return estado.velocidad * 0.8;
    case 'minar': return estado.velocidad * 0.8; // extracción corta, sin movimiento
    default: return 100;
  }
}

function siguienteTick(agora) {
  const anim = estado.anim;
  anim.i++;
  if (anim.i >= anim.ticks.length) {
    const fin = anim.fin;
    estado.anim = null;
    actualizarBotonEjecutar();
    if (fin) fin();
    return false;
  }
  const tk = anim.ticks[anim.i];
  anim.t0 = agora;
  anim.dur = duracionTick(tk);

  if (tk.tipo === 'mover') {
    sonar('motor');
    estado.vis.nave.x = tk.hasta.x;
    estado.vis.nave.y = tk.hasta.y;
    if (tk.recogio) {
      sonar('minar'); // recogida de estrella al volar por encima
      // Volar por encima de una estrella la recoge, pero NO da mineral:
      // el mineral solo lo suma el tick «minar» (ver rama siguiente).
      estado.vis.estrellas.delete(claveCelda(tk.recogio.x, tk.recogio.y));
      estado.efectos.push({ tipo: 'chispa', x: tk.recogio.x, y: tk.recogio.y, t0: agora, dur: 550 });
    }
  } else if (tk.tipo === 'minar') {
    // minar(): la nave no se mueve; quita la estrella y suma mineral al HUD
    sonar('minar');
    estado.vis.estrellas.delete(claveCelda(tk.celda.x, tk.celda.y));
    estado.vis.recursos += 1;
    actualizarHud();
    estado.efectos.push({ tipo: 'chispa', x: tk.celda.x, y: tk.celda.y, t0: agora, dur: 550 });
  } else if (tk.tipo === 'girar') {
    let delta = (DIR_A_ANG[tk.hasta] - DIR_A_ANG[tk.desde]) % 360;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    anim.angDesde = estado.vis.nave.ang;
    anim.angDelta = delta;
    estado.vis.nave.ang += delta;
  } else if (tk.tipo === 'disparo') {
    sonar('disparo');
    tk._rocaQuita = false;
  } else if (tk.tipo === 'choque') {
    estado.efectos.push({
      tipo: 'explosion', x: tk.celda.x, y: tk.celda.y,
      t0: agora + anim.dur * 0.35, dur: 750,
    });
  } else if (tk.tipo === 'construir') {
    estado.vis.construido = true;
    estado.vis.recursos -= estado.vis.obra ? estado.vis.obra.coste : 0;
    actualizarHud();
    estado.efectos.push({ tipo: 'chispa', x: tk.celda.x, y: tk.celda.y, t0: agora, dur: 700 });
  }
  return true;
}

function avanzarAnim(agora) {
  const anim = estado.anim;
  if (!anim) return;
  for (;;) {
    const tk = anim.ticks[anim.i];
    if (tk && tk.tipo === 'disparo' && tk.impacto && !tk._rocaQuita) {
      if ((agora - anim.t0) / anim.dur >= 0.55) {
        tk._rocaQuita = true;
        estado.vis.rocas.delete(claveCelda(tk.celda.x, tk.celda.y));
        estado.efectos.push({ tipo: 'explosion', x: tk.celda.x, y: tk.celda.y, t0: agora, dur: 600 });
      }
    }
    if (!anim || (agora - anim.t0) / anim.dur < 1) break;
    if (!siguienteTick(agora)) break;
  }
}

function reproducir(ticks, alAcabar) {
  estado.anim = { ticks, i: -1, t0: 0, dur: 1, angDesde: 0, angDelta: 0, fin: alAcabar };
  siguienteTick(performance.now());
  actualizarBotonEjecutar();
}

function bucle(agora) {
  avanzarAnim(agora);
  dibujar(agora);
  requestAnimationFrame(bucle);
}

/* Botón «■ Parar»: aborta la animación en curso sin victoria, derrota ni progreso.
   El canvas se redibuja con el estado visual actual (estado.vis), de modo que el
   jugador ve dónde quedó la nave. */
function pararAnimacion() {
  if (!estado.anim) return;
  estado.anim = null;
  estado.efectos = [];
  actualizarBotonEjecutar();
  dibujar();
  consolaLinea('Animación detenida.', 'sistema');
}

/* Restauración puramente VISUAL del tablero: vuelve estado.vis al snapshot
   inicial del nivel (nave al inicio, estrellas/rocas originales, HUD a 0).
   No reinicia la simulación: la próxima ejecución crea una Simulacion nueva
   desde cero (ejecutar() reasigna estado.vis e estado.visInicio en cada run). */
function restaurarInicio() {
  if (!estado.visInicio) return;
  estado.vis = estado.visInicio;
  estado.efectos = [];
  actualizarHud();
  dibujar();
}

/* ---------------- Ejecutar el código del jugador ---------------- */

function errorProgramacion(e) {
  sonar('error');
  consolaLinea(`Error en la línea ${e.linea != null ? e.linea : '?'}: ${e.message}`, 'error');
  consolaLinea('Corrige el código y pulsa ▶ Ejecutar de nuevo (Ctrl+Enter).', 'sistema');
}

function comprobarResultado(sim) {
  const nv = NIVELES[estado.nivelActual];
  actualizarBotonEjecutar();

  /* La victoria la decide la simulación (sim.victoria): los niveles del
     Capítulo 2 exigen requisitos (obra construida, mineral, estrellas) además
     de llegar a la meta. */
  const gano = sim.victoria;
  const total = nv.nivel.estrellas.length;
  const recogidas = sim.estrellasRecogidas;

  if (gano) {
    sonar('victoria');
    if (nv.id > estado.progreso) {
      estado.progreso = nv.id;
      guardarProgreso();
      construirPestanas();
    }
    const haySiguiente = estado.nivelActual + 1 < NIVELES.length;
    let mensaje = `Estrellas recogidas: ${recogidas} de ${total}` +
      (recogidas === total ? '. ¡Todas! ✨' : '.');
    const botones = [['↩ Repetir misión', () => ocultarOverlay()]];
    if (haySiguiente) {
      botones.push(['Siguiente misión →', () => seleccionarNivel(estado.nivelActual + 1), true]);
    } else {
      mensaje += ' Has completado todas las misiones: ¡oficialmente sabes programar en Python!';
      sonar('mision'); // cierre de la campaña completa
    }
    consolaLinea('✓ ¡Misión completada!', 'exito');
    mostrarOverlay({ titulo: '¡Misión completada!', mensaje, clase: 'exito', botones });
  } else {
    const enMeta = sim.enMeta();
    if (enMeta) {
      mostrarOverlay({
        titulo: 'Objetivo incompleto',
        mensaje: `Tu nave atracó en la base, pero la misión pedía más: ${sim.requisitoPendiente()}. Revisa el objetivo y vuelve a intentarlo.`,
        clase: 'fallo',
        botones: [['↩ Reintentar', () => { ocultarOverlay(); restaurarInicio(); }, true]],
      });
      consolaLinea('Atracaste en la base, pero el objetivo está incompleto.', 'aviso');
    } else {
      mostrarOverlay({
        titulo: 'Misión incompleta',
        mensaje: 'Tu nave no llegó al anillo de la base. Revisa tu código y vuelve a intentarlo.',
        clase: 'fallo',
        botones: [['↩ Reintentar', () => { ocultarOverlay(); restaurarInicio(); }, true]],
      });
      consolaLinea('La nave no llegó a la base. Revisa tu código.', 'aviso');
    }
  }
}

/* En pantallas pequeñas (≤980px, la misma media query que el CSS) la rejilla
   pone el panel de vuelo primero y deja el editor abajo: al empezar a
   ejecutarse, la animación ocurriría fuera de la vista. Desplazamos el panel
   al inicio de la vista; en escritorio no se toca el scroll. Guardas para
   entornos sin scrollIntoView (los stubs de los tests) y respeto a
   prefers-reduced-motion vía motionOK (smooth solo si el usuario lo permite). */
function desplazarAAnimacion() {
  if (!esMovil()) return;
  if (!panelVuelo || !panelVuelo.scrollIntoView) return;
  try {
    panelVuelo.scrollIntoView({ behavior: motionOK ? 'smooth' : 'auto', block: 'start' });
  } catch (e) { /* el scroll es cosmético: si el navegador lo rechaza, la ejecución sigue */ }
}

function ejecutar() {
  // Ejecutar es siempre un gesto del usuario: primer punto válido para crear
  // el AudioContext (además de click/keydown globales).
  habilitarAudio();
  // Si había una animación en curso (p. ej. Ctrl+Enter durante la reproducción),
  // se descarta junto con su callback de fin y arranca una ejecución nueva
  // sin dejar estado colgado (botón, consola ni overlay).
  estado.anim = null;
  ocultarOverlay();
  ocultarAutocompletar();
  consolaLimpiar();

  const nv = NIVELES[estado.nivelActual];
  const sim = new Simulacion({ ...nv.nivel, requisito: nv.requisito });
  estado.visInicio = visInicial(sim); // snapshot inicial (objetos independientes: la animación muta estado.vis in situ)
  estado.vis = visInicial(sim);
  estado.efectos = [];
  actualizarHud();

  const interp = new Interprete();
  interp.alImprimir = (t) => {
    if (t.indexOf('Objetivo incompleto:') === 0) {
      consolaLinea(`⚠ ${t}. Revisa el objetivo de la misión.`, 'aviso');
    } else {
      consolaLinea(t);
    }
  };
  registrarAPI(interp, sim);

  let ast;
  try {
    ast = parsear(editor.value);
  } catch (e) {
    actualizarBotonEjecutar();
    if (e.esPy) { errorProgramacion(e); return; } // error de parseo/tokenizado: NO hay scroll
    throw e;
  }

  /* El parseo ha pasado: el programa empieza a ejecutarse (aunque falle en
     tiempo de ejecución). En móvil llevamos el panel de vuelo a la vista. */
  desplazarAAnimacion();

  try {
    interp.ejecutar(ast);
    // Victory is only evaluated once the code has finished running cleanly.
    sim.finalizar();
  } catch (e) {
    if (e instanceof PyJuegoError) {
      sonar('error');
      const linea = e.linea != null ? ` (línea ${e.linea})` : '';
      consolaLinea(`✗ ${e.message}${linea}`, 'error');
      reproducir(sim.ticks, () => {
        actualizarBotonEjecutar();
        mostrarOverlay({
          titulo: '¡Nave destrozada!',
          mensaje: e.message,
          clase: 'fallo',
          botones: [['↩ Reintentar', () => { ocultarOverlay(); restaurarInicio(); }, true]],
        });
      });
      return;
    }
    actualizarBotonEjecutar();
    if (e.esPy) { errorProgramacion(e); return; }
    throw e;
  }

  reproducir(sim.ticks, () => comprobarResultado(sim));
}

/* ---------------- Arranque ---------------- */

function iniciar() {
  cargarProgreso();
  actualizarBotonDebug();
  actualizarBotonSonido();
  configurarCanvas();
  construirAyuda();
  $('#btn-ejecutar').addEventListener('click', ejecutar);
  $('#btn-parar').addEventListener('click', pararAnimacion);
  $('#btn-ayuda').addEventListener('click', mostrarAyuda);
  $('#ayuda-cerrar').addEventListener('click', ocultarAyuda);
  ayudaOverlay.addEventListener('click', (e) => {
    if (e.target === ayudaOverlay) ocultarAyuda();
  });
  // Buscador del panel de ayuda: re-renderiza al teclear
  $('#ayuda-buscar').addEventListener('input', (e) => {
    construirAyuda(e.target.value);
  });
  // Click fuera del autocompletado lo cierra
  window.addEventListener('click', (e) => {
    if (e.target !== editor) ocultarAutocompletar();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ayudaOverlay.className.includes('visible')) ocultarAyuda();
  });
  seleccionarNivel(Math.min(estado.progreso, NIVELES.length - 1));
  requestAnimationFrame(bucle);
}

iniciar();