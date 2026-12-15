/* ============================================================
   Simulación del juego y API que el código Python controla
   La nave tiene rumbo: 0=derecha, 1=abajo, 2=izquierda, 3=arriba
   ============================================================ */
'use strict';

const DIRS = [
  { dx: 1, dy: 0 },   // derecha
  { dx: 0, dy: 1 },   // abajo
  { dx: -1, dy: 0 },  // izquierda
  { dx: 0, dy: -1 },  // arriba
];
const NOMBRES_DIR = ['derecha', 'abajo', 'izquierda', 'arriba'];

/* Nombre del tipo de un valor como Python: int, float, str, bool, list,
   dict, NoneType… (los diccionarios del intérprete se detectan por esDic) */
function nombreTipoPy(v) {
  if (v === null || v === undefined) return 'NoneType';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (typeof v === 'string') return 'str';
  if (Array.isArray(v)) return 'list';
  if (v.esDic) return 'dict';
  if (v.esFuncion || v.nativo) return 'function';
  return 'objeto';
}

class PyJuegoError extends Error {
  constructor(mensaje, linea) {
    super(mensaje);
    this.name = 'PyJuegoError';
    this.linea = linea || null;
    this.esPy = true;
  }
}

class Simulacion {
  constructor(def) {
    this.ancho = def.ancho || 16;
    this.alto = def.alto || 12;
    this.nave = { x: def.nave.x, y: def.nave.y, dir: def.nave.dir };
    this.rocas = new Set(def.rocas.map(([x, y]) => `${x},${y}`));
    this.estrellas = new Set(def.estrellas.map(([x, y]) => `${x},${y}`));
    this.meta = { x: def.meta.x, y: def.meta.y };
    this.ticks = [];          // acciones para animar
    this.estrellasRecogidas = 0;
    this.choco = false;
    this.recursos = 0;
    this.construido = false;
    this.obra = def.obra ? { x: def.obra.x, y: def.obra.y, coste: def.obra.coste } : null;
    this.requisito = def.requisito || null;
    this.victoria = false;
    this.avisoIncompleto = false;
    this.alImprimir = null;
  }

  clave(x, y) { return `${x},${y}`; }

  dentro(x, y) {
    return x >= 0 && y >= 0 && x < this.ancho && y < this.alto;
  }

  esRoca(x, y) {
    return !this.dentro(x, y) || this.rocas.has(this.clave(x, y));
  }

  hayEstrella(x, y) {
    return this.estrellas.has(this.clave(x, y));
  }

  celdaFrente() {
    const d = DIRS[this.nave.dir];
    return { x: this.nave.x + d.dx, y: this.nave.y + d.dy };
  }

  /* --- acciones que graban ticks para la animación --- */

  avanza(linea) {
    const f = this.celdaFrente();
    const desde = { x: this.nave.x, y: this.nave.y };
    if (this.rocas.has(this.clave(f.x, f.y))) {
      this.choco = true;
      this.ticks.push({ tipo: 'choque', desde, celda: f, dir: this.nave.dir });
      throw new PyJuegoError('La nave chocó con una roca. Usa disparar() o esquívala.', linea);
    }
    if (!this.dentro(f.x, f.y)) {
      this.choco = true;
      this.ticks.push({ tipo: 'choque', desde, celda: f, dir: this.nave.dir, fuera: true });
      throw new PyJuegoError('La nave salió del mapa. ¡Cuidado con los bordes!', linea);
    }
    this.nave.x = f.x;
    this.nave.y = f.y;
    let recogio = null;
    if (this.estrellas.has(this.clave(f.x, f.y))) {
      this.estrellas.delete(this.clave(f.x, f.y));
      this.estrellasRecogidas++;
      recogio = { x: f.x, y: f.y };
    }
    this.ticks.push({ tipo: 'mover', desde, hasta: { x: f.x, y: f.y }, dir: this.nave.dir, recogio });
    this.comprobarVictoria();
  }

  gira(sentido, linea) {
    const desde = this.nave.dir;
    this.nave.dir = (this.nave.dir + sentido + 4) % 4;
    this.ticks.push({ tipo: 'girar', desde, hasta: this.nave.dir });
  }

  dispara(linea) {
    const f = this.celdaFrente();
    const impacto = this.rocas.has(this.clave(f.x, f.y));
    if (impacto) this.rocas.delete(this.clave(f.x, f.y));
    this.ticks.push({
      tipo: 'disparo',
      desde: { x: this.nave.x, y: this.nave.y },
      celda: f,
      dir: this.nave.dir,
      impacto,
    });
    return impacto;
  }

  /* --- victoria y nuevas mecánicas (Capítulo 2: Ingenieros) --- */

  enMeta() {
    return this.nave.x === this.meta.x && this.nave.y === this.meta.y;
  }

  requisitoCumplido() {
    if (!this.requisito) return true;
    if (this.requisito.construido && !this.construido) return false;
    if (this.requisito.recursos !== undefined && this.recursos < this.requisito.recursos) return false;
    if (this.requisito.estrellasRecogidas !== undefined && this.estrellasRecogidas < this.requisito.estrellasRecogidas) return false;
    return true;
  }

  requisitoPendiente() {
    if (!this.requisito) return '';
    const partes = [];
    if (this.requisito.construido && !this.construido) partes.push('construye la obra');
    if (this.requisito.recursos !== undefined && this.recursos < this.requisito.recursos) {
      partes.push(`consigue ${this.requisito.recursos - this.recursos} recurso(s) más`);
    }
    if (this.requisito.estrellasRecogidas !== undefined && this.estrellasRecogidas < this.requisito.estrellasRecogidas) {
      partes.push(`recoge ${this.requisito.estrellasRecogidas - this.estrellasRecogidas} estrella(s) más`);
    }
    return partes.join(' y ');
  }

  /* Durante la ejecución NUNCA se marca victoria (la nave puede pasar por
     encima de la meta sin ganar): solo se avisa una sola vez si la nave está
     en la meta y falta el requisito del nivel. La victoria real se evalúa en
     finalizar(), cuando el código del jugador termina de ejecutarse. */
  comprobarVictoria() {
    if (!this.enMeta()) return;
    if (!this.requisitoCumplido() && !this.avisoIncompleto && this.alImprimir) {
      this.avisoIncompleto = true;
      this.alImprimir('Objetivo incompleto: ' + this.requisitoPendiente());
    }
  }

  /* Victory is evaluated ONLY when the player's code has finished running:
     passing over the meta mid-run does not win; the ship must END on the
     meta (plus level requirement). */
  finalizar() {
    this.victoria = this.enMeta() && this.requisitoCumplido();
  }

  /* minar(): recolecta la estrella de la celda delante sin mover la nave.
     Suma recursos y devuelve su posición [x, y] como posicion(). */
  minar(linea) {
    const f = this.celdaFrente();
    if (!this.hayEstrella(f.x, f.y)) {
      throw new PyJuegoError('No hay nada que minar delante', linea);
    }
    this.estrellas.delete(this.clave(f.x, f.y));
    this.recursos++;
    this.estrellasRecogidas++;
    // Tick propio (no «mover»): la nave NO se mueve, solo extrae la estrella.
    // La UI suma vis.recursos aquí y no en los ticks «mover» con recogio.
    this.ticks.push({
      tipo: 'minar',
      desde: { x: this.nave.x, y: this.nave.y },
      celda: { x: f.x, y: f.y },
      dir: this.nave.dir,
    });
    this.comprobarVictoria();
    return [f.x, f.y];
  }

  /* construir(): construye la obra del nivel si la nave está encima
     y hay recursos suficientes. Descuenta el coste de recursos. */
  construir(linea) {
    if (!this.obra) {
      throw new PyJuegoError('Aquí no hay ninguna obra que construir', linea);
    }
    if (this.nave.x !== this.obra.x || this.nave.y !== this.obra.y) {
      throw new PyJuegoError('La nave no está sobre la obra. Aparca encima para construirla.', linea);
    }
    if (this.construido) {
      throw new PyJuegoError('La obra ya está construida', linea);
    }
    if (this.recursos < this.obra.coste) {
      throw new PyJuegoError(`Faltan recursos: tienes ${this.recursos}, la obra cuesta ${this.obra.coste}. Mina estrellas con minar()`, linea);
    }
    this.recursos -= this.obra.coste;
    this.construido = true;
    this.ticks.push({ tipo: 'construir', celda: { x: this.obra.x, y: this.obra.y } });
    if (this.alImprimir) this.alImprimir('¡Obra construida!');
    this.comprobarVictoria();
  }
}

/* Registra en el intérprete las funciones que usa el código del jugador */
function registrarAPI(interp, sim) {
  sim.alImprimir = (t) => interp.alImprimir(t);
  interp.registrar('avanza', (args, linea) => { sim.avanza(linea); return null; });
  interp.registrar('gira_derecha', (args, linea) => { sim.gira(1, linea); return null; });
  interp.registrar('gira_izquierda', (args, linea) => { sim.gira(3, linea); return null; });
  interp.registrar('hay_roca', () => {
    const f = sim.celdaFrente();
    return sim.esRoca(f.x, f.y);
  });
  interp.registrar('hay_estrella', () => {
    const f = sim.celdaFrente();
    return sim.hayEstrella(f.x, f.y);
  });
  interp.registrar('hay_meta', () => {
    const f = sim.celdaFrente();
    return f.x === sim.meta.x && f.y === sim.meta.y;
  });
  interp.registrar('disparar', (args, linea) => sim.dispara(linea));
  interp.registrar('dirigimiento', () => NOMBRES_DIR[sim.nave.dir]);
  interp.registrar('posicion', () => [sim.nave.x, sim.nave.y]);
  interp.registrar('minar', (args, linea) => sim.minar(linea));
  interp.registrar('construir', (args, linea) => { sim.construir(linea); return null; });
  interp.registrar('hablar', (args, linea) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new PyJuegoError('hablar() necesita un texto entre comillas, p.ej. hablar("¡Hola!")', linea);
    }
    if (sim.alImprimir) sim.alImprimir('Estela-1: ' + args[0]);
    return null;
  });
  interp.registrar('tipo', (args, linea) => {
    if (args.length !== 1) {
      throw new PyJuegoError('tipo() necesita exactamente un valor, p.ej. tipo(3)', linea);
    }
    if (sim.alImprimir) sim.alImprimir('tipo: ' + nombreTipoPy(args[0]));
    return null;
  });
}

const NIVELES = [
  {
    id: 1,
    nombre: 'Primer vuelo',
    concepto: 'Secuencias: código línea a línea',
    objetivo: 'Lleva la nave hasta el anillo de la base. Recoge las estrellas de paso.',
    pista: 'La nave empieza mirando a la derecha y la base está 8 celdas más adelante. Cada vez que llamas a avanza() recorre una celda. ¡Escribe avanza() ocho veces!',
    plantilla: `# ¡Bienvenido, piloto! Tú eres el cerebro de la nave Estela-1.
#
#   avanza()          -> avanza una celda hacia donde miras
#   gira_derecha()    -> gira 90° a la derecha
#   gira_izquierda()  -> gira 90° a la izquierda
#
# La nave ya tiene dos pasos escritos. Completa el código
# para llegar al anillo de la base.

avanza()
avanza()

`,
    solucion: `avanza()
avanza()
avanza()
avanza()
avanza()
avanza()
avanza()
avanza()
`,
    nivel: {
      nave: { x: 1, y: 6, dir: 0 },
      meta: { x: 9, y: 6 },
      rocas: [],
      estrellas: [[4, 6], [7, 6]],
    },
  },
  {
    id: 2,
    nombre: 'El desvío',
    concepto: 'Bucles: for ... in range(...)',
    objetivo: 'Rodea el muro de rocas y llega a la base usando bucles for.',
    pista: 'Con for i in range(8): avanza() das 8 pasos sin repetir la línea. Ruta: 8 pasos a la derecha, gira a la derecha, 8 pasos abajo, gira a la izquierda, 4 pasos a la derecha.',
    plantilla: `# El pasillo es muy largo y escribir avanza() una y
# otra vez es aburrido y propenso a errores.
#
#   for i in range(5):     <- repite el bloque 5 veces
#       avanza()
#
# Rodea el muro de rocas y llega a la base.

for i in range(3):
    avanza()

`,
    solucion: `for i in range(8):
    avanza()
gira_derecha()
for i in range(8):
    avanza()
gira_izquierda()
for i in range(4):
    avanza()
`,
    nivel: {
      nave: { x: 1, y: 1, dir: 0 },
      meta: { x: 13, y: 9 },
      rocas: [[10, 1], [10, 2], [10, 3], [10, 4], [10, 5], [10, 6], [10, 7]],
      estrellas: [[5, 1], [9, 5], [12, 9]],
    },
  },
  {
    id: 3,
    nombre: 'Piloto automático',
    concepto: 'Bucles while y sensores',
    objetivo: 'Usa un bucle while con el sensor hay_meta() para acercarte a la base.',
    pista: 'while not hay_meta(): avanza() mueve la nave hasta que la base esté justo delante. Como el bucle para "mirando" la base, falta un último avanza() fuera del bucle.',
    plantilla: `# ¿Y si la nave decidiera sola cuándo parar?
#
# Sensores (miran la celda que tienes delante):
#   hay_roca()  -> ¿hay una roca delante?
#   hay_estrella()  -> ¿hay una estrella delante?
#   hay_meta()  -> ¿está la base delante?
#
# Estructura:
#   while not hay_meta():
#       avanza()
#
# Ojo: cuando el bucle pare, ¿dónde estará la nave?

`,
    solucion: `while not hay_meta():
    avanza()
avanza()
`,
    nivel: {
      nave: { x: 1, y: 6, dir: 0 },
      meta: { x: 13, y: 6 },
      rocas: [],
      estrellas: [[5, 6], [9, 6]],
    },
  },
  {
    id: 4,
    nombre: 'Campo de asteroides',
    concepto: 'Condicionales if + disparar()',
    objetivo: 'Destruye los asteroides del pasillo y llega a la base.',
    pista: 'Dentro del bucle, pregunta al sensor: if hay_roca(): disparar(). Y recuerda el último paso cuando la base esté delante.',
    plantilla: `# Los asteroides bloquean el pasillo... pero hay_roca()
# te avisa y disparar() los destruye.
#
# Combina todo lo aprendido:
#
#   while not hay_meta():
#       if ...:
#           disparar()
#       avanza()
#
# ¿Y cuando la base esté justo delante? ¿Falta algo?

`,
    solucion: `while not hay_meta():
    if hay_roca():
        disparar()
    avanza()
avanza()
`,
    nivel: {
      nave: { x: 1, y: 6, dir: 0 },
      meta: { x: 14, y: 6 },
      rocas: [[6, 6], [9, 6], [12, 6]],
      estrellas: [[3, 6], [7, 6], [11, 6]],
    },
  },
  {
    id: 5,
    nombre: 'Constructor de funciones',
    concepto: 'Funciones: def',
    objetivo: 'Crea una función para avanzar varias veces y haz el viaje completo recogiendo las 5 estrellas.',
    pista: 'def avanza_varias(n): con un for i in range(n): avanza() dentro. Después llámala: avanza_varias(7), gira_derecha(), avanza_varias(6), gira_izquierda(), avanza_varias(4).',
    plantilla: `# Los viajes espaciales se repiten: en vez de copiar
# líneas, crea tus propios comandos con def.
#
#   def avanza_varias(n):
#       for i in range(n):
#           avanza()
#
# Luego la usas como cualquier orden:
#   avanza_varias(3)
#
# Recoge las 5 estrellas y llega a la base.

`,
    solucion: `def avanza_varias(n):
    for i in range(n):
        avanza()

avanza_varias(7)
gira_derecha()
avanza_varias(6)
gira_izquierda()
avanza_varias(4)
`,
    nivel: {
      nave: { x: 1, y: 2, dir: 0 },
      meta: { x: 12, y: 8 },
      rocas: [[11, 2], [3, 6], [13, 4]],
      estrellas: [[4, 2], [6, 2], [8, 2], [8, 5], [8, 8]],
    },
  },
  {
    id: 6,
    nombre: 'Misión final',
    concepto: 'Todo mezclado: funciones + bucles + if',
    objetivo: 'Cruza el muro de rocas, supera el asteroida traidor y llega a la base.',
    pista: 'Crea una función avanza_seguro(n) que en cada paso haga if hay_roca(): disparar() antes de avanza(). Ruta: avanza_seguro(5), gira_izquierda(), avanza_seguro(8), gira_derecha(), avanza_seguro(8).',
    plantilla: `# MISIÓN FINAL: un muro de rocas parte el mapa por la
# mitad y hay un asteroida suelto en la ruta de arriba.
#
# Usa TODO lo aprendido:
#   - una función que avance "seguro" (disparando si hace falta)
#   - bucles for y range() para contar los pasos
#   - girar para cambiar de rumbo
#
# Rumbos: empiezas mirando a la DERECHA.

`,
    solucion: `def avanza_seguro(n):
    for i in range(n):
        if hay_roca():
            disparar()
        avanza()

avanza_seguro(5)
gira_izquierda()
avanza_seguro(8)
gira_derecha()
avanza_seguro(8)
`,
    nivel: {
      nave: { x: 1, y: 10, dir: 0 },
      meta: { x: 14, y: 2 },
      rocas: [
        [7, 4], [7, 5], [7, 6], [7, 7], [7, 8], [7, 9], [7, 10], [7, 11],
        [4, 7], [10, 6], [12, 9], [5, 2], [10, 2],
      ],
      estrellas: [[3, 10], [7, 2], [11, 4], [13, 7], [9, 9]],
    },
  },
  {
    id: 7,
    nombre: 'La cuenta de mineral',
    concepto: 'Variables: contar con un contador',
    objetivo: 'Cuenta cuántas estrellas hay en el pasillo guardando el número en una variable y llega a la base.',
    pista: 'Crea un contador antes del bucle (mineral = 0), súmale 1 cada vez que hay_estrella() y avanza. Al final, imprímelo con print().',
    plantilla: `# Las variables guardan valores y puedes
# ir modificándolos. El patrón «contador»
# es básico de la ingeniería:
#
#   mineral = 0
#   for i in range(9):
#       if hay_estrella():
#           mineral = mineral + 1
#       avanza()
#
# Cuenta las estrellas del pasillo y llega a la base.

mineral = 0
for i in range(9):
    if hay_estrella():
        pass
    avanza()

`,
    solucion: `mineral = 0
for i in range(9):
    if hay_estrella():
        mineral = mineral + 1
    avanza()
print("mineral:", mineral)
`,
    nivel: {
      nave: { x: 1, y: 3, dir: 0 },
      meta: { x: 10, y: 3 },
      rocas: [[4, 6], [8, 1]],
      estrellas: [[3, 3], [5, 3], [7, 3]],
    },
    requisito: { estrellasRecogidas: 3 },
    teoria: {
      titulo: 'Variables y contadores',
      texto: 'Una variable es una caja con nombre que guarda un valor. El patrón contador (empezar en 0 y sumar 1 en cada repetición) sirve para contar cosas: estrellas, pasos, enemigos… Al final puedes usar el número con print() o en cálculos.',
      ejemplo: `mineral = 0
for i in range(5):
    mineral = mineral + 1
print("mineral:", mineral)`,
    },
  },
  {
    id: 8,
    nombre: 'Tipos a bordo',
    concepto: 'Tipos: str, bool, int y función tipo()',
    objetivo: 'Programa la nave con datos de distintos tipos y comprueba cada uno con tipo().',
    pista: 'Guarda un texto en nombre, True en escudo y 42 en energia. Habla con hablar(nombre) y pregunta tipo(nombre), tipo(escudo), tipo(energia) y tipo(posicion()).',
    plantilla: `# Los datos tienen TIPO: un texto (str),
# un booleano (True/False), un número entero
# (int)… La función tipo() te dice cuál es:
#
#   tipo("hola")   -> str
#   tipo(True)     -> bool
#   tipo(3)        -> int
#
# Crea variables de cada tipo, salúdalas con
# hablar() y comprueba su tipo con tipo().

nombre = "Nova"
escudo = True
energia = 42

hablar(nombre)
tipo(nombre)

`,
    solucion: `nombre = "Nova"
escudo = True
energia = 42
hablar(nombre)
tipo(nombre)
tipo(escudo)
tipo(energia)
tipo(posicion())
for i in range(8):
    avanza()
`,
    nivel: {
      nave: { x: 1, y: 2, dir: 0 },
      meta: { x: 9, y: 2 },
      rocas: [[4, 5], [10, 6]],
      estrellas: [[5, 2], [7, 2]],
    },
    teoria: {
      titulo: 'Los tipos de datos',
      texto: 'Cada dato tiene un tipo: str es un texto entre comillas, bool solo puede ser True o False, int es un entero y list una lista. La función tipo(x) te devuelve el nombre del tipo, muy útil para depurar: ¿tu variable guarda lo que crees que guarda?',
      ejemplo: `nombre = "Nova"
vida = 3
activado = True
print(nombre, vida, activado)`,
    },
  },
  {
    id: 9,
    nombre: 'Distancia exacta',
    concepto: 'Aritmética: operar con listas y números',
    objetivo: 'Calcula cuántas celdas faltan para la base y recorre exactamente esa distancia.',
    pista: 'p = posicion() devuelve [x, y]. Con faltan = 11 - p[0] calculas la distancia; buclea mientras faltan > 1 recalculando, y da un último avanza(). str(faltan) convierte el número a texto para hablar().',
    plantilla: `# La nave puede HACER MATEMÁTICAS:
#
#   p = posicion()      -> [x, y] de la nave
#   faltan = 11 - p[0]  -> distancia a la base
#   hablar("Faltan " + str(faltan))
#
# Recorre la distancia exacta hasta la base
# sin pasaros ni un paso.

p = posicion()
faltan = 11 - p[0]
hablar("Base a " + str(faltan) + " celdas")

while faltan > 1:
    avanza()
    faltan = 11 - posicion()[0]

avanza()

`,
    solucion: `p = posicion()
faltan = 11 - p[0]
hablar("Base a " + str(faltan) + " celdas")
while faltan > 1:
    avanza()
    faltan = 11 - posicion()[0]
avanza()
`,
    nivel: {
      nave: { x: 1, y: 3, dir: 0 },
      meta: { x: 11, y: 3 },
      rocas: [[6, 6], [13, 1]],
      estrellas: [[4, 3], [8, 3]],
    },
    teoria: {
      titulo: 'Aritmética y conversiones',
      texto: 'Python calcula con los números: + - * // % y compara con > < == !=. Las posiciones son listas, asi que p[0] es la x. Para mezclar números con texto usa str(): "Llego en " + str(faltan) + " pasos".',
      ejemplo: `x = 8
y = 1
print(x > y, x - y, x % y)`,
    },
  },
  {
    id: 10,
    nombre: 'La bodega',
    concepto: 'Listas: guardar varias cosas',
    objetivo: 'Usa minar() para extraer las 2 estrellas del almacén superior y guarda su posición en una lista.',
    pista: 'Con la nave en (4,3): gira_izquierda(), minar(), gira_derecha(), 2 avanza(), gira_izquierda(), minar(), gira_derecha() y 3 avanza() hasta la base. Suma las posiciones con botin = botin + [minar()].',
    plantilla: `# minar() extrae la estrella de la celda
# delante (sin mover la nave) y devuelve su
# posición [x, y]. Las LISTAS guardan varias
# cosas en orden:
#
#   botin = []
#   botin = botin + [minar()]
#
# Sube al almacén, mina las 2 estrellas
# guardando su posición, y vuelve a la base.

botin = []

`,
    solucion: `botin = []
for i in range(3):
    avanza()
gira_izquierda()
botin = botin + [minar()]
gira_derecha()
for i in range(2):
    avanza()
gira_izquierda()
botin = botin + [minar()]
gira_derecha()
for i in range(3):
    avanza()
print(botin)
`,
    nivel: {
      nave: { x: 1, y: 3, dir: 0 },
      meta: { x: 9, y: 3 },
      rocas: [[8, 7], [2, 9], [12, 5]],
      estrellas: [[4, 2], [6, 2]],
    },
    requisito: { estrellasRecogidas: 2, recursos: 2 },
    teoria: {
      titulo: 'Listas',
      texto: 'Una lista agrupa varios valores entre corchetes: botin = [[1, 2], "oro"]. Puedes sumarle elementos con botin + [nuevo] (crea una lista nueva) y medir su tamaño con len(botin). minar() devuelve una lista, así que cada extracción se añade tal cual.',
      ejemplo: `botin = [[1, 2], "oro"]
print(botin, len(botin))`,
    },
  },
  {
    id: 11,
    nombre: 'La obra del sector',
    concepto: 'Diccionarios y construir()',
    objetivo: 'Mina todo el mineral del pasillo, llénalo en un diccionario y construye la obra de la base.',
    pista: 'inventario = {"mineral": 0}; en el bucle, si hay_estrella(): minar() e inventario["mineral"] += 1. Al llegar a la base (hay obra) usa construir(): cuesta 5 recursos de tu nave. Recuerda: construir() usa los recursos del HUD (los que suma minar()), no el diccionario inventario.',
    plantilla: `# La base tiene una OBRA que reconstruir.
# Los DICCIONARIOS guardan valores con nombre:
#
#   inventario = {"mineral": 0}
#   inventario["mineral"] += 1
#
# minar() suma recursos. Construye con
# construir() cuando estés sobre la obra
# y tengas mineral suficiente.

inventario = {"mineral": 0}

`,
    solucion: `inventario = {"mineral": 0}
while not hay_meta():
    if hay_estrella():
        minar()
    inventario["mineral"] += 1
    avanza()
avanza()
construir()
`,
    nivel: {
      nave: { x: 1, y: 3, dir: 0 },
      meta: { x: 11, y: 3 },
      obra: { x: 11, y: 3, coste: 5 },
      rocas: [[5, 7], [13, 9]],
      estrellas: [[2, 3], [4, 3], [6, 3], [8, 3], [10, 3]],
    },
    requisito: { construido: true },
    teoria: {
      titulo: 'Diccionarios',
      texto: 'Un diccionario asocia claves con valores: inventario = {"mineral": 0}. Lee y escribe con inventario["mineral"]. minar() añade recursos a la nave y construir() los gasta para levantar una obra: tienes que estar sobre ella y tener recursos suficientes. Ojo: construir() consume los recursos que tu nave ha minado (los que ves en el HUD), no el diccionario inventario. Ese diccionario es un ejercicio de Python para practicar; lo que de verdad paga la obra son los recursos de la nave.',
      ejemplo: `inventario = {"mineral": 0}
inventario["mineral"] += 5
print(inventario)`,
    },
  },
  {
    id: 12,
    nombre: 'Misión final del ingeniero',
    concepto: 'Todo mezclado: def + listas + diccionarios + obra',
    objetivo: 'Rompe el muro con disparar(), mina las 3 estrellas guardando cada posición, y construye la obra en la base.',
    pista: 'Crea recoger_estrella() que devuelva minar() si hay_estrella() y None si no. Dentro del bucle: pos = recoger_estrella(), si pos != None añádela a botin, dispara si hay_roca() y avanza. Al final construir() y hablar(). Ojo: construir() se paga con los recursos de la nave (los del HUD), no con el diccionario inventario.',
    plantilla: `# MISIÓN FINAL DEL INGENIERO: un muro de
# rocas bloquea el pasillo, hay 3 estrellas
# que MINAR (no basta con pasar por ellas)
# y una obra en la base.
#
# Usa TODO:
#   - def que devuelva minar() o None
#   - botin (lista) e inventario (diccionario)
#   - disparar() contra el muro
#   - construir() al llegar a la base

def recoger_estrella():
    pass

`,
    solucion: `def recoger_estrella():
    if hay_estrella():
        return minar()
    return None

botin = []
inventario = {"mineral": 0}
while not hay_meta():
    pos = recoger_estrella()
    if pos != None:
        botin = botin + [pos]
    inventario["mineral"] += 1
    if hay_roca():
        disparar()
    avanza()
avanza()
construir()
hablar("¡Misión completa, capitán!")
`,
    nivel: {
      nave: { x: 1, y: 8, dir: 0 },
      meta: { x: 13, y: 8 },
      obra: { x: 13, y: 8, coste: 3 },
      rocas: [[6, 4], [6, 5], [6, 6], [6, 7], [6, 8], [10, 2], [3, 2], [14, 4]],
      estrellas: [[4, 8], [8, 8], [11, 8]],
    },
    requisito: { construido: true, estrellasRecogidas: 3 },
    teoria: {
      titulo: 'Funciones que devuelven valores',
      texto: 'Una función puede devolver un dato con return: lo que escribas después de return viaja hasta quien la llamó. Si la función termina sin return (o return None), devuelve None. Así recoger_estrella() devuelve la posición minada… o None si no había nada. Y recuerda: construir() consume los recursos que tu nave ha minado (los que ves en el HUD), no el diccionario inventario; ese diccionario es solo un ejercicio de Python.',
      ejemplo: `def doble(n):
    return n * 2

print(doble(21))`,
    },
  },
];


if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Simulacion, registrarAPI, PyJuegoError, NIVELES, DIRS, NOMBRES_DIR };
}