/* ============================================================
   Intérprete de un subconjunto de Python (educativo)
   Soporta: variables, números, texto, booleanos, listas,
   diccionarios, aritmética (+ - * / // % **), comparaciones,
   in / not in, and/or/not, if/elif/else, while, for ... in
   (range o lista), break/continue, def/return con ámbito local
   tipo Python (global nombre), print, len, range, int, str,
   abs, min, max.
   ============================================================ */
'use strict';

class PyError extends Error {
  constructor(mensaje, linea) {
    super(mensaje);
    this.name = 'PyError';
    this.linea = linea || null;
    this.esPy = true;
  }
}

/* ---------------- Tokenizador ---------------- */

function tokenize(texto, linea) {
  const tokens = [];
  let i = 0;
  const esDigito = (c) => c >= '0' && c <= '9';
  const OPS_DOS = ['==', '!=', '<=', '>=', '//', '**', '+=', '-=', '*=', '/='];

  while (i < texto.length) {
    const c = texto[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '#') break;

    // Cadenas de texto
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < texto.length && texto[j] !== c) {
        if (texto[j] === '\\' && j + 1 < texto.length) {
          const esc = texto[j + 1];
          s += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
          j += 2;
        } else { s += texto[j]; j++; }
      }
      if (j >= texto.length) throw new PyError('Cadena de texto sin cerrar', linea);
      tokens.push({ tipo: 'CADENA', valor: s, linea });
      i = j + 1;
      continue;
    }

    // Números
    if (esDigito(c)) {
      let j = i;
      while (j < texto.length && (esDigito(texto[j]) || texto[j] === '.')) j++;
      const num = parseFloat(texto.slice(i, j));
      if (Number.isNaN(num)) throw new PyError('Número no válido', linea);
      tokens.push({ tipo: 'NUMERO', valor: num, linea });
      i = j;
      continue;
    }

    // Nombres y palabras clave
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < texto.length && /[A-Za-z0-9_]/.test(texto[j])) j++;
      const nombre = texto.slice(i, j);
      // f-strings: la palabra «f» pegada a una cadena de texto.
      if (nombre === 'f' && (texto[j] === '"' || texto[j] === "'")) {
        throw new PyError(
          'Órbita Py no admite f-strings. Usa print("Hola " + nombre) para unir textos y valores',
          linea
        );
      }
      tokens.push({ tipo: 'NOMBRE', valor: nombre, linea });
      i = j;
      continue;
    }

    // Operadores de dos caracteres
    const dos = texto.slice(i, i + 2);
    if (OPS_DOS.includes(dos)) {
      tokens.push({ tipo: 'OP', valor: dos, linea });
      i += 2;
      continue;
    }

    // Operadores y puntuación de un carácter
    if ('+-*/%<>[]=(),:{}'.includes(c)) {
      tokens.push({ tipo: 'OP', valor: c, linea });
      i++;
      continue;
    }

    // Punto: este intérprete no tiene atributos ni métodos. Si el punto
    // sigue a un nombre o a un texto, es una llamada tipo lista.append(x)
    // → mensaje didáctico en vez del genérico «carácter inesperado».
    if (c === '.') {
      const anterior = tokens[tokens.length - 1];
      if (anterior && (anterior.tipo === 'NOMBRE' || anterior.tipo === 'CADENA')) {
        let j = i + 1;
        while (j < texto.length && /[A-Za-z0-9_]/.test(texto[j])) j++;
        const metodo = texto.slice(i + 1, j);
        if (metodo) {
          const ejemplo = anterior.tipo === 'NOMBRE'
            ? `${anterior.valor}.${metodo}()`
            : `texto.${metodo}()`;
          throw new PyError(
            `Órbita Py no tiene métodos como ${ejemplo}. Para listas usa: lista = lista + [nuevo]. Para textos usa len(texto) y rangos.`,
            linea
          );
        }
      }
      throw new PyError(`Carácter inesperado: «${c}»`, linea);
    }

    throw new PyError(`Carácter inesperado: «${c}»`, linea);
  }
  return tokens;
}

/* ---------------- Parser de expresiones ---------------- */

class ParserExpr {
  constructor(tokens, linea) {
    this.tokens = tokens;
    this.linea = linea;
    this.pos = 0;
  }
  actual() { return this.tokens[this.pos] || null; }
  comer(valor) {
    const t = this.actual();
    if (t && t.valor === valor) { this.pos++; return true; }
    return false;
  }
  esperar(valor, que) {
    if (!this.comer(valor)) {
      const t = this.actual();
      throw new PyError(
        t ? `Se esperaba ${que} y encontré «${t.valor}»` : `Se esperaba ${que}`,
        this.linea
      );
    }
  }
  fin() {
    const t = this.actual();
    if (t) throw new PyError(`Sobra «${t.valor}» en esta línea`, this.linea);
  }
  esPalabra(v) {
    const t = this.actual();
    return t && t.tipo === 'NOMBRE' && t.valor === v;
  }

  parsear() { const e = this.or(); this.fin(); return e; }

  or() {
    let izq = this.and();
    while (this.esPalabra('or')) {
      this.pos++;
      izq = { tipo: 'logico', op: 'or', izq, der: this.and() };
    }
    return izq;
  }
  and() {
    let izq = this.no();
    while (this.esPalabra('and')) {
      this.pos++;
      izq = { tipo: 'logico', op: 'and', izq, der: this.no() };
    }
    return izq;
  }
  no() {
    if (this.esPalabra('not')) { this.pos++; return { tipo: 'no', v: this.no() }; }
    return this.comparacion();
  }
  comparacion() {
    let izq = this.suma();
    const t = this.actual();
    // «in» / «not in» (lista, texto y diccionario)
    if (t && t.tipo === 'NOMBRE' && t.valor === 'in') {
      this.pos++;
      return { tipo: 'in', negado: false, izq, der: this.suma(), linea: this.linea };
    }
    if (t && t.tipo === 'NOMBRE' && t.valor === 'not' &&
        this.tokens[this.pos + 1] && this.tokens[this.pos + 1].valor === 'in') {
      this.pos += 2;
      return { tipo: 'in', negado: true, izq, der: this.suma(), linea: this.linea };
    }
    if (t && t.tipo === 'OP' && ['==', '!=', '<=', '>=', '<', '>'].includes(t.valor)) {
      this.pos++;
      const der = this.suma();
      // Comparaciones encadenadas (a < b < c): no se admiten; mejor un
      // mensaje didáctico que un error críptico posterior.
      const t2 = this.actual();
      if (t2 && t2.tipo === 'OP' && ['==', '!=', '<=', '>=', '<', '>'].includes(t2.valor)) {
        throw new PyError(
          'Órbita Py no admite comparaciones encadenadas como a < b < c. Usa (a < b) and (b < c).',
          this.linea
        );
      }
      return { tipo: 'comparacion', op: t.valor, izq, der, linea: this.linea };
    }
    return izq;
  }
  suma() {
    let izq = this.producto();
    for (;;) {
      if (this.comer('+')) izq = { tipo: 'binario', op: '+', izq, der: this.producto(), linea: this.linea };
      else if (this.comer('-')) izq = { tipo: 'binario', op: '-', izq, der: this.producto(), linea: this.linea };
      else break;
    }
    return izq;
  }
  producto() {
    let izq = this.unario();
    for (;;) {
      const t = this.actual();
      if (t && t.tipo === 'OP' && ['*', '/', '//', '%'].includes(t.valor)) {
        this.pos++;
        izq = { tipo: 'binario', op: t.valor, izq, der: this.unario(), linea: this.linea };
      } else break;
    }
    return izq;
  }
  // El unario (-/+) liga MÁS flojo que ** : -2 ** 2 es -(2 ** 2) == -4,
  // pero el exponente sí puede llevar signo : 2 ** -1 vale 0.5.
  unario() {
    if (this.comer('-')) return { tipo: 'unario', op: '-', v: this.unario(), linea: this.linea };
    if (this.comer('+')) return this.unario();
    return this.potencia();
  }
  potencia() {
    const base = this.sufijo();
    if (this.comer('**')) return { tipo: 'binario', op: '**', izq: base, der: this.unario(), linea: this.linea };
    return base;
  }
  sufijo() {
    let expr = this.primario();
    for (;;) {
      if (this.comer('(')) {
        const args = [];
        if (!this.comer(')')) {
          for (;;) {
            args.push(this.or());
            if (this.comer(',')) { if (this.comer(')')) break; continue; }
            this.esperar(')', 'un cierre «)»');
            break;
          }
        }
        expr = { tipo: 'llamada', fn: expr, args, linea: this.linea };
      } else if (this.comer('[')) {
        const idx = this.or();
        this.esperar(']', 'un cierre «]»');
        expr = { tipo: 'indice', obj: expr, idx, linea: this.linea };
      } else break;
    }
    return expr;
  }
  primario() {
    const t = this.actual();
    if (!t) throw new PyError('La expresión termina antes de tiempo', this.linea);
    if (t.tipo === 'NUMERO') { this.pos++; return { tipo: 'numero', v: t.valor }; }
    if (t.tipo === 'CADENA') { this.pos++; return { tipo: 'cadena', v: t.valor }; }
    if (t.tipo === 'NOMBRE') {
      if (t.valor === 'True') { this.pos++; return { tipo: 'booleano', v: true }; }
      if (t.valor === 'False') { this.pos++; return { tipo: 'booleano', v: false }; }
      if (t.valor === 'None') { this.pos++; return { tipo: 'nada' }; }
      this.pos++;
      return { tipo: 'variable', n: t.valor, linea: this.linea };
    }
    if (t.valor === '(') {
      this.pos++;
      const e = this.or();
      this.esperar(')', 'un cierre «)»');
      return e;
    }
    if (t.valor === '[') {
      this.pos++;
      const elementos = [];
      if (!this.comer(']')) {
        for (;;) {
          elementos.push(this.or());
          if (this.comer(',')) { if (this.comer(']')) break; continue; }
          this.esperar(']', 'un cierre «]»');
          break;
        }
      }
      return { tipo: 'lista', elementos };
    }
    if (t.valor === '{') {
      this.pos++;
      const pares = [];
      if (!this.comer('}')) {
        for (;;) {
          const clave = this.or();
          this.esperar(':', 'dos puntos «:» entre clave y valor');
          const valor = this.or();
          pares.push({ clave, valor });
          if (this.comer(',')) { if (this.comer('}')) break; continue; }
          this.esperar('}', 'un cierre «}»');
          break;
        }
      }
      return { tipo: 'diccionario', pares };
    }
    throw new PyError(`No esperaba «${t.valor}» aquí`, this.linea);
  }
}

/* ---------------- Parser de sentencias (basado en líneas) ---------------- */

function parsear(src) {
  const lineas = [];
  src.replace(/\r\n?/g, '\n').split('\n').forEach((texto, i) => {
    if (texto.trim() === '' || texto.trim().startsWith('#')) return;
    const prefijo = texto.match(/^[\t ]*/)[0];
    const indent = prefijo.replace(/\t/g, '    ').length;
    lineas.push({ indent, texto: texto.trim(), num: i + 1 });
  });

  let pos = 0;
  const actual = () => lineas[pos] || null;

  function parsearBloque(indent) {
    const stmts = [];
    while (actual() && actual().indent >= indent) {
      if (actual().indent > indent) {
        throw new PyError('Indentación inesperada: usa 4 espacios por nivel', actual().num);
      }
      stmts.push(parsearStmt());
    }
    return stmts;
  }

  function parsearSuite(indentPadre, lineaCabecera) {
    const sig = actual();
    if (!sig || sig.indent <= indentPadre) {
      throw new PyError('Falta el bloque indentado después de «:» (usa 4 espacios)', sig ? sig.num : lineaCabecera);
    }
    return parsearBloque(sig.indent);
  }

  function parsearIf() {
    const clauses = [];
    for (;;) {
      const L = actual();
      const kw = L.texto.split(/\s/)[0];
      const tokens = tokenize(L.texto, L.num);
      const px = new ParserExpr(tokens.slice(1), L.num); // salta if/elif
      const cond = px.or();
      px.esperar(':', 'dos puntos «:» al final');
      px.fin();
      pos++;
      const cuerpo = parsearSuite(L.indent, L.num);
      clauses.push({ cond, cuerpo, num: L.num });

      const sig = actual();
      if (sig && sig.indent === L.indent && /^elif\b/.test(sig.texto)) continue;
      if (sig && sig.indent === L.indent && /^else\s*:/.test(sig.texto)) {
        pos++;
        clauses.push({ cond: null, cuerpo: parsearSuite(L.indent, sig.num), num: sig.num });
      }
      break;
    }
    return { tipo: 'if', clauses, num: clauses[0].num };
  }

  function parsearWhile() {
    const L = actual();
    const tokens = tokenize(L.texto, L.num);
    const px = new ParserExpr(tokens.slice(1), L.num); // salta «while»
    const cond = px.or();
    px.esperar(':', 'dos puntos «:» al final');
    px.fin();
    pos++;
    return { tipo: 'while', cond, cuerpo: parsearSuite(L.indent, L.num), num: L.num };
  }

  function parsearFor() {
    const L = actual();
    const tokens = tokenize(L.texto, L.num);
    if (!tokens[1] || tokens[1].tipo !== 'NOMBRE') {
      throw new PyError('Falta el nombre de la variable del bucle (for i in ...)', L.num);
    }
    const nombre = tokens[1].valor;
    let idxIn = -1;
    for (let i = 2; i < tokens.length; i++) {
      if (tokens[i].tipo === 'NOMBRE' && tokens[i].valor === 'in') { idxIn = i; break; }
    }
    if (idxIn < 0) throw new PyError('Falta «in» en el bucle for', L.num);
    const px = new ParserExpr(tokens.slice(idxIn + 1), L.num);
    const iterable = px.or();
    px.esperar(':', 'dos puntos «:» al final');
    px.fin();
    pos++;
    return { tipo: 'for', nombre, iterable, cuerpo: parsearSuite(L.indent, L.num), num: L.num };
  }

  function parsearDef() {
    const L = actual();
    const tokens = tokenize(L.texto, L.num);
    if (!tokens[1] || tokens[1].tipo !== 'NOMBRE') {
      throw new PyError('Falta el nombre de la función después de «def»', L.num);
    }
    const nombre = tokens[1].valor;
    if (!tokens[2] || tokens[2].valor !== '(') {
      throw new PyError('Falta «(» después del nombre de la función', L.num);
    }
    let i = 3;
    const params = [];
    for (;;) {
      if (!tokens[i]) throw new PyError('Falta el cierre «)» en la función', L.num);
      if (tokens[i].valor === ')' || tokens[i].valor === ':') break;
      if (tokens[i].tipo !== 'NOMBRE') {
        throw new PyError('Parámetro no válido en la función', L.num);
      }
      params.push(tokens[i].valor);
      i++;
      if (tokens[i] && tokens[i].valor === ',') { i++; continue; }
    }
    if (tokens[i] && tokens[i].valor === ')') i++;
    const px = new ParserExpr(tokens.slice(i), L.num);
    px.esperar(':', 'dos puntos «:» al final');
    px.fin();
    pos++;
    return { tipo: 'def', nombre, params, cuerpo: parsearSuite(L.indent, L.num), num: L.num };
  }

  function parsearReturn() {
    const L = actual();
    pos++;
    if (L.texto === 'return') return { tipo: 'return', valor: null, num: L.num };
    const tokens = tokenize(L.texto, L.num);
    const px = new ParserExpr(tokens.slice(1), L.num); // salta «return»
    const valor = px.or();
    px.fin();
    return { tipo: 'return', valor, num: L.num };
  }

  function parsearStmt() {
    const L = actual();
    const tokens = tokenize(L.texto, L.num);
    if (tokens.length === 0) { pos++; return { tipo: 'paso', num: L.num }; }
    const t0 = tokens[0];
    const kw = t0.tipo === 'NOMBRE' ? t0.valor : null;

    if (kw === 'if') { return parsearIf(); }
    if (kw === 'while') { return parsearWhile(); }
    if (kw === 'for') { return parsearFor(); }
    if (kw === 'def') { return parsearDef(); }
    if (kw === 'return') { return parsearReturn(); }
    if (kw === 'pass') { pos++; return { tipo: 'paso', num: L.num }; }
    if (kw === 'break') { pos++; return { tipo: 'salto', salto: 'break', num: L.num }; }
    if (kw === 'continue') { pos++; return { tipo: 'salto', salto: 'continue', num: L.num }; }
    if (kw === 'global') {
      pos++;
      const resto = tokens.slice(1);
      const nombres = [];
      for (let i = 0; i < resto.length; i++) {
        if (resto[i].tipo !== 'NOMBRE') {
          throw new PyError('global solo admite nombres de variables separados por comas', L.num);
        }
        nombres.push(resto[i].valor);
        if (i + 1 < resto.length && resto[i + 1].valor !== ',') {
          throw new PyError('Falta una coma «,» en la sentencia global', L.num);
        }
        if (resto[i + 1] && resto[i + 1].valor === ',') i++;
      }
      if (nombres.length === 0) throw new PyError('Falta el nombre después de «global»', L.num);
      return { tipo: 'global', nombres, num: L.num };
    }
    if (kw === 'elif' || kw === 'else') {
      throw new PyError(`«${kw}» sin un «if» que lo preceda`, L.num);
    }

    // Asignación: x = ...  /  x += ...  etc.
    const OPS_ASIGN = ['=', '+=', '-=', '*=', '/='];
    if (t0.tipo === 'NOMBRE' && tokens[1] && tokens[1].tipo === 'OP' && OPS_ASIGN.includes(tokens[1].valor)) {
      const op = tokens[1].valor;
      const px = new ParserExpr(tokens.slice(2), L.num);
      const valor = px.or();
      px.fin();
      pos++;
      return { tipo: 'asignacion', nombre: t0.valor, op, valor, num: L.num };
    }

    // Asignación por índice/clave: x[0] = ...  /  inv["mineral"] += 1  etc.
    if (t0.tipo === 'NOMBRE' && tokens[1] && tokens[1].valor === '[') {
      let nivel = 0, cierre = -1;
      for (let k = 1; k < tokens.length; k++) {
        if (tokens[k].valor === '[') nivel++;
        else if (tokens[k].valor === ']') { nivel--; if (nivel === 0) { cierre = k; break; } }
      }
      const op = cierre > 0 ? tokens[cierre + 1] : null;
      if (op && op.tipo === 'OP' && OPS_ASIGN.includes(op.valor)) {
        const pxIdx = new ParserExpr(tokens.slice(2, cierre), L.num);
        const idx = pxIdx.or();
        pxIdx.fin();
        const pxVal = new ParserExpr(tokens.slice(cierre + 2), L.num);
        const valor = pxVal.or();
        pxVal.fin();
        pos++;
        return { tipo: 'asignacionIndice', nombre: t0.valor, idx, op: op.valor, valor, num: L.num };
      }
    }

    // Sentencia de expresión (llamadas, print, ...)
    const px = new ParserExpr(tokens, L.num);
    const expr = px.or();
    px.fin();
    pos++;
    return { tipo: 'expresion', expr, num: L.num };
  }

  const cuerpo = parsearBloque(0);
  if (pos < lineas.length) {
    throw new PyError('Indentación inesperada al final del código', lineas[pos].num);
  }
  return { tipo: 'bloque', cuerpo };
}

/* ---------------- Entornos y valores ---------------- */

function nuevoEntorno(padre) {
  return { vars: new Map(), padre, globales: null };
}
function entornoGet(env, nombre) {
  let e = env;
  while (e) {
    if (e.vars.has(nombre)) return e.vars.get(nombre);
    e = e.padre;
  }
  return undefined;
}
function entornoSet(env, nombre, valor) {
  env.vars.set(nombre, valor);
}

function esVerdadero(v) {
  if (v === null || v === undefined || v === false) return false;
  if (v === true) return true;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Diccionario) return v.pares.size > 0;
  return true;
}

function nombreTipo(v) {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (typeof v === 'string') return 'str';
  if (typeof v === 'boolean') return 'bool';
  if (Array.isArray(v)) return 'list';
  if (v instanceof Diccionario) return 'dict';
  if (v && (v.nativo || v.esFuncion)) return 'function';
  return 'objeto';
}

function formatearClave(k) {
  if (typeof k === 'string') return "'" + k.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  return formatear(k);
}

function formatear(v) {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') {
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10);
  }
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return '[' + v.map(formatear).join(', ') + ']';
  if (v instanceof Diccionario) {
    const partes = [];
    for (const [k, val] of v.pares) partes.push(formatearClave(k) + ': ' + formatear(val));
    return '{' + partes.join(', ') + '}';
  }
  if (v && v.esFuncion) return `<función ${v.nombre}>`;
  if (v && v.nativo) return '<función>';
  return String(v);
}

class SenalRetorno {
  constructor(valor) { this.valor = valor; }
}

class SenalSalto {
  constructor(salto, num) { this.salto = salto; this.num = num; }
}

class Diccionario {
  constructor() { this.esDic = true; this.pares = new Map(); }
}

/* Nombres asignados en el cuerpo de una función (para el ámbito local):
   asignaciones, variables de for, def anidadas; resta los declarados global. */
function coletarLocales(stmts) {
  const nombres = new Set();
  const globales = new Set();
  const recolectar = (s) => {
    if (!s) return;
    switch (s.tipo) {
      case 'asignacion':
      case 'asignacionIndice':
        nombres.add(s.nombre); break;
      case 'for':
        nombres.add(s.nombre);
        s.cuerpo.forEach(recolectar); break;
      case 'while':
        s.cuerpo.forEach(recolectar); break;
      case 'if':
        s.clauses.forEach((cl) => cl.cuerpo.forEach(recolectar)); break;
      case 'def':
        nombres.add(s.nombre); break;
      case 'global':
        s.nombres.forEach((n) => globales.add(n)); break;
    }
  };
  stmts.forEach(recolectar);
  for (const g of globales) nombres.delete(g);
  return nombres;
}

class FuncionUsuaria {
  constructor(nombre, params, cuerpo, cierre) {
    this.esFuncion = true;
    this.nombre = nombre;
    this.params = params;
    this.cuerpo = cuerpo;
    this.cierre = cierre;
    this.locales = coletarLocales(cuerpo);
  }
}

/* ---------------- Intérprete ---------------- */

const LIMITE_PASOS = 300000;
const LIMITE_BUCLE = 20000;

class Interprete {
  constructor() {
    this.global = nuevoEntorno(null);
    this.pasos = 0;
    this.alImprimir = (texto) => console.log(texto);
    this.instalarBuiltins();
  }

  marcarPaso(linea) {
    if (++this.pasos > LIMITE_PASOS) {
      throw new PyError('Demasiadas operaciones: ¿hay un bucle que nunca termina?', linea);
    }
  }

  instalarBuiltins() {
    const G = this.global.vars;
    const nat = (fn) => ({ nativo: true, fn });

    G.set('print', nat((args, linea) => {
      this.alImprimir(args.map(formatear).join(' '));
      return null;
    }));

    G.set('range', nat((args, linea) => {
      if (args.length < 1 || args.length > 3) {
        throw new PyError('range() admite de 1 a 3 argumentos', linea);
      }
      const nums = args.map((a, i) => {
        if (typeof a !== 'number' || !Number.isInteger(a)) {
          throw new PyError(`El argumento ${i + 1} de range() debe ser un entero`, linea);
        }
        return a;
      });
      let inicio = 0, fin, paso = 1;
      if (nums.length === 1) fin = nums[0];
      else { inicio = nums[0]; fin = nums[1]; paso = nums[2]; }
      if (paso === 0) throw new PyError('range(): el paso no puede ser 0', linea);
      const resultado = [];
      if (paso > 0) {
        for (let x = inicio; x < fin; x += paso) resultado.push(x);
      } else {
        for (let x = inicio; x > fin; x += paso) resultado.push(x);
      }
      if (resultado.length > 100000) throw new PyError('range() demasiado grande', linea);
      return resultado;
    }));

    G.set('len', nat((args, linea) => {
      if (args.length !== 1) throw new PyError('len() espera 1 argumento', linea);
      const v = args[0];
      if (typeof v === 'string' || Array.isArray(v)) return v.length;
      if (v instanceof Diccionario) return v.pares.size;
      throw new PyError(`len() no funciona con ${nombreTipo(v)}`, linea);
    }));

    G.set('int', nat((args, linea) => {
      if (args.length !== 1) throw new PyError('int() espera 1 argumento', linea);
      const v = args[0];
      if (typeof v === 'number') return Math.trunc(v);
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (typeof v === 'string') {
        const n = parseInt(v.trim(), 10);
        if (Number.isNaN(n)) throw new PyError(`No se puede convertir «${v}» a entero`, linea);
        return n;
      }
      throw new PyError(`int() no funciona con ${nombreTipo(v)}`, linea);
    }));

    G.set('float', nat((args, linea) => {
      if (args.length !== 1) throw new PyError('float() espera 1 argumento', linea);
      const v = args[0];
      if (typeof v === 'number') return v;
      if (typeof v === 'string') {
        const n = parseFloat(v.trim());
        if (Number.isNaN(n)) throw new PyError(`No se puede convertir «${v}» a número`, linea);
        return n;
      }
      throw new PyError(`float() no funciona con ${nombreTipo(v)}`, linea);
    }));

    G.set('str', nat((args, linea) => {
      if (args.length !== 1) throw new PyError('str() espera 1 argumento', linea);
      return formatear(args[0]);
    }));

    G.set('abs', nat((args, linea) => {
      if (args.length !== 1 || typeof args[0] !== 'number') {
        throw new PyError('abs() espera 1 número', linea);
      }
      return Math.abs(args[0]);
    }));

    const minMax = (esMin) => nat((args, linea) => {
      let vals = args;
      if (args.length === 1 && Array.isArray(args[0])) vals = args[0];
      if (vals.length === 0) throw new PyError(`${esMin ? 'min' : 'max'}() necesita al menos un valor`, linea);
      if (!vals.every((v) => typeof v === 'number')) {
        throw new PyError(`${esMin ? 'min' : 'max'}() solo funciona con números`, linea);
      }
      return esMin ? Math.min(...vals) : Math.max(...vals);
    });
    G.set('min', minMax(true));
    G.set('max', minMax(false));
  }

  registrar(nombre, fnNativa) {
    this.global.vars.set(nombre, { nativo: true, fn: fnNativa });
  }

  ejecutar(ast) {
    const senal = this.ejecutarBloque(ast.cuerpo, this.global);
    if (senal instanceof SenalSalto) {
      throw new PyError(`«${senal.salto}» fuera de un bucle`, senal.num);
    }
    return senal;
  }

  ejecutarBloque(stmts, entorno) {
    for (const s of stmts) {
      const senal = this.ejecutarStmt(s, entorno);
      if (senal) return senal;
    }
    return null;
  }

  ejecutarStmt(s, entorno) {
    this.marcarPaso(s.num);
    switch (s.tipo) {
      case 'paso':
        return null;

      case 'expresion':
        this.evaluar(s.expr, entorno);
        return null;

      case 'asignacion': {
        const valor = this.evaluar(s.valor, entorno);
        if (s.op === '=') {
          if (entorno.globales && entorno.globales.has(s.nombre)) {
            this.global.vars.set(s.nombre, valor);
          } else {
            entornoSet(entorno, s.nombre, valor);
          }
        } else {
          const actual = entornoGet(entorno, s.nombre);
          if (actual === undefined) {
            throw new PyError(`La variable «${s.nombre}» no existe. Usa «=» para crearla`, s.num);
          }
          const op = s.op[0]; // +, -, *, /
          const nuevo = this.aritmetico(op, actual, valor, s.num);
          if (entorno.globales && entorno.globales.has(s.nombre)) {
            this.global.vars.set(s.nombre, nuevo);
          } else {
            entornoSet(entorno, s.nombre, nuevo);
          }
        }
        return null;
      }

      case 'asignacionIndice': {
        const obj = this.evaluar({ tipo: 'variable', n: s.nombre, linea: s.num }, entorno);
        const idx = this.evaluar(s.idx, entorno);
        const valor = this.evaluar(s.valor, entorno);
        const op = s.op[0]; // '=', '+', '-', '*', '/'

        if (obj instanceof Diccionario) {
          if (s.op !== '=' && !obj.pares.has(idx)) {
            throw new PyError(`La clave «${formatearClave(idx)}» no está en el diccionario`, s.num);
          }
          const nuevo = s.op === '=' ? valor : this.aritmetico(op, obj.pares.get(idx), valor, s.num);
          obj.pares.set(idx, nuevo);
          return null;
        }
        if (typeof obj === 'string') {
          throw new PyError('No se puede asignar a un texto (str): los textos no se modifican', s.num);
        }
        if (!Array.isArray(obj)) {
          throw new PyError(`No se puede asignar a ${nombreTipo(obj)}`, s.num);
        }
        if (typeof idx !== 'number' || !Number.isInteger(idx)) {
          throw new PyError('Los índices deben ser enteros', s.num);
        }
        let i = idx;
        if (i < 0) i += obj.length;
        if (i < 0 || i >= obj.length) {
          throw new PyError(`Índice ${idx} fuera de la lista (tamaño ${obj.length})`, s.num);
        }
        obj[i] = s.op === '=' ? valor : this.aritmetico(op, obj[i], valor, s.num);
        return null;
      }

      case 'global': {
        if (!entorno.globales) entorno.globales = new Set();
        for (const n of s.nombres) entorno.globales.add(n);
        return null;
      }

      case 'salto':
        return new SenalSalto(s.salto, s.num);

      case 'if': {
        for (const cl of s.clauses) {
          if (cl.cond === null || esVerdadero(this.evaluar(cl.cond, entorno))) {
            const senal = this.ejecutarBloque(cl.cuerpo, entorno);
            if (senal) return senal;
            return null;
          }
        }
        return null;
      }

      case 'while': {
        let iter = 0;
        while (esVerdadero(this.evaluar(s.cond, entorno))) {
          this.marcarPaso(s.num);
          if (++iter > LIMITE_BUCLE) {
            throw new PyError('El bucle while no termina (más de 20000 vueltas)', s.num);
          }
          const senal = this.ejecutarBloque(s.cuerpo, entorno);
          if (senal instanceof SenalRetorno) return senal;
          if (senal instanceof SenalSalto) {
            if (senal.salto === 'break') break;
            continue;
          }
        }
        return null;
      }

      case 'for': {
        const iterable = this.evaluar(s.iterable, entorno);
        let items;
        if (Array.isArray(iterable)) items = iterable;
        else if (typeof iterable === 'string') items = iterable.split('');
        else if (iterable instanceof Diccionario) items = [...iterable.pares.keys()];
        else throw new PyError(`No se puede iterar sobre ${nombreTipo(iterable)}`, s.num);
        for (const item of items) {
          this.marcarPaso(s.num);
          entornoSet(entorno, s.nombre, item);
          const senal = this.ejecutarBloque(s.cuerpo, entorno);
          if (senal instanceof SenalRetorno) return senal;
          if (senal instanceof SenalSalto) {
            if (senal.salto === 'break') break;
            continue;
          }
        }
        return null;
      }

      case 'def':
        entornoSet(entorno, s.nombre, new FuncionUsuaria(s.nombre, s.params, s.cuerpo, entorno));
        return null;

      case 'return': {
        const valor = s.valor ? this.evaluar(s.valor, entorno) : null;
        return new SenalRetorno(valor);
      }
    }
    throw new PyError('Sentencia no reconocida', s.num);
  }

  aritmetico(op, a, b, linea) {
    const nums = typeof a === 'number' && typeof b === 'number';
    const strs = typeof a === 'string' && typeof b === 'string';
    switch (op) {
      case '+':
        if (nums) return a + b;
        if (strs) return a + b;
        // Decisión didáctica: lista + lista concatena y crea una lista nueva
        // (también vale «+=» sobre listas).
        if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
        throw new PyError(`No se puede sumar ${nombreTipo(a)} con ${nombreTipo(b)}`, linea);
      case '-':
        if (nums) return a - b;
        throw new PyError(`No se puede restar ${nombreTipo(a)} con ${nombreTipo(b)}`, linea);
      case '*':
        if (nums) return a * b;
        if (typeof a === 'string' && typeof b === 'number' && Number.isInteger(b) && b >= 0) return a.repeat(b);
        if (typeof b === 'string' && typeof a === 'number' && Number.isInteger(a) && a >= 0) return b.repeat(a);
        throw new PyError(`No se puede multiplicar ${nombreTipo(a)} por ${nombreTipo(b)}`, linea);
      case '/':
        if (!nums) throw new PyError(`No se puede dividir ${nombreTipo(a)} entre ${nombreTipo(b)}`, linea);
        if (b === 0) throw new PyError('División por cero', linea);
        return a / b;
      case '//':
        if (!nums) throw new PyError(`No se puede dividir ${nombreTipo(a)} entre ${nombreTipo(b)}`, linea);
        if (b === 0) throw new PyError('División por cero', linea);
        return Math.floor(a / b);
      case '%':
        if (!nums) throw new PyError(`No se puede calcular el módulo de ${nombreTipo(a)} y ${nombreTipo(b)}`, linea);
        if (b === 0) throw new PyError('Módulo por cero', linea);
        return ((a % b) + b) % b; // igual que Python
      case '**':
        if (!nums) throw new PyError(`No se puede elevar ${nombreTipo(a)} a ${nombreTipo(b)}`, linea);
        return Math.pow(a, b);
    }
    throw new PyError(`Operador desconocido: ${op}`, linea);
  }

  evaluar(n, entorno) {
    switch (n.tipo) {
      case 'numero': return n.v;
      case 'cadena': return n.v;
      case 'booleano': return n.v;
      case 'nada': return null;

      case 'variable': {
        if (entorno.localNames && entorno.localNames.has(n.n) && !entorno.vars.has(n.n)) {
          throw new PyError(
            `«${n.n}» es local a ${entorno.funcNombre}() y todavía no tiene valor; usa global o pásalo como parámetro`,
            n.linea || n.num
          );
        }
        const v = entornoGet(entorno, n.n);
        if (v === undefined) {
          throw new PyError(`La variable «${n.n}» no existe. ¿La has definido antes?`, n.linea || n.num);
        }
        return v;
      }

      case 'unario': {
        const v = this.evaluar(n.v, entorno);
        if (typeof v !== 'number') throw new PyError(`No se puede aplicar «-» a un ${nombreTipo(v)}`, n.linea);
        return -v;
      }

      case 'no':
        return !esVerdadero(this.evaluar(n.v, entorno));

      case 'logico': {
        const izq = this.evaluar(n.izq, entorno);
        if (n.op === 'and') return esVerdadero(izq) ? this.evaluar(n.der, entorno) : izq;
        return esVerdadero(izq) ? izq : this.evaluar(n.der, entorno);
      }

      case 'comparacion': {
        const a = this.evaluar(n.izq, entorno);
        const b = this.evaluar(n.der, entorno);
        switch (n.op) {
          case '==': return igualValor(a, b);
          case '!=': return !igualValor(a, b);
        }
        const mismoTipo = (typeof a === typeof b) && (typeof a === 'number' || typeof a === 'string');
        if (!mismoTipo) {
          throw new PyError(`No se pueden comparar ${nombreTipo(a)} con ${nombreTipo(b)} con «${n.op}»`, n.linea);
        }
        switch (n.op) {
          case '<': return a < b;
          case '>': return a > b;
          case '<=': return a <= b;
          case '>=': return a >= b;
        }
        throw new PyError('Comparación desconocida', n.linea);
      }

      case 'binario':
        return this.aritmetico(n.op, this.evaluar(n.izq, entorno), this.evaluar(n.der, entorno), n.linea);

      case 'in': {
        const aguja = this.evaluar(n.izq, entorno);
        const cont = this.evaluar(n.der, entorno);
        let dentro;
        if (Array.isArray(cont)) {
          dentro = cont.some((v) => igualValor(v, aguja));
        } else if (typeof cont === 'string') {
          if (typeof aguja !== 'string') {
            throw new PyError(`No se puede usar «in» con un ${nombreTipo(aguja)} dentro de un str`, n.linea);
          }
          dentro = cont.includes(aguja);
        } else if (cont instanceof Diccionario) {
          dentro = cont.pares.has(aguja);
        } else {
          throw new PyError(`No se puede usar «in» con ${nombreTipo(cont)}`, n.linea);
        }
        return n.negado ? !dentro : dentro;
      }

      case 'lista':
        return n.elementos.map((e) => this.evaluar(e, entorno));

      case 'diccionario': {
        const dic = new Diccionario();
        for (const par of n.pares) {
          dic.pares.set(this.evaluar(par.clave, entorno), this.evaluar(par.valor, entorno));
        }
        return dic;
      }

      case 'indice': {
        const obj = this.evaluar(n.obj, entorno);
        let idx = this.evaluar(n.idx, entorno);

        if (obj instanceof Diccionario) {
          if (!obj.pares.has(idx)) {
            throw new PyError(`La clave «${formatearClave(idx)}» no está en el diccionario`, n.linea);
          }
          return obj.pares.get(idx);
        }

        if (typeof idx !== 'number' || !Number.isInteger(idx)) {
          throw new PyError('Los índices deben ser enteros', n.linea);
        }
        const original = idx;
        if (typeof obj === 'string' || Array.isArray(obj)) {
          const largo = obj.length;
          let i = idx;
          if (i < 0) i += largo;
          if (i < 0 || i >= largo) {
            const que = typeof obj === 'string' ? 'del texto' : 'de la lista';
            throw new PyError(`Índice ${original} fuera ${que} (tamaño ${largo})`, n.linea);
          }
          return obj[i];
        }
        throw new PyError(`No se puede indexar ${nombreTipo(obj)}`, n.linea);
      }

      case 'llamada': {
        // input() no existe: mensaje didáctico concreto (salvo que el
        // programa haya definido su propia función «input»).
        if (n.fn && n.fn.tipo === 'variable' && n.fn.n === 'input' &&
            entornoGet(entorno, 'input') === undefined) {
          throw new PyError(
            'Órbita Py no tiene input(): el programa no puede pedir datos al jugador. Usa variables o paso de argumentos en funciones.',
            n.linea
          );
        }
        const fn = this.evaluar(n.fn, entorno);
        const args = n.args.map((a) => this.evaluar(a, entorno));
        if (fn && fn.nativo) return fn.fn(args, n.linea);
        if (fn && fn.esFuncion) return this.llamarFuncion(fn, args, n.linea);
        throw new PyError(`${formatear(fn)} no se puede llamar como función`, n.linea);
      }
    }
    throw new PyError('Expresión no reconocida', n.linea);
  }

  llamarFuncion(f, args, linea) {
    this.marcarPaso(linea);
    if (args.length !== f.params.length) {
      throw new PyError(
        `La función «${f.nombre}» espera ${f.params.length} argumento(s) y recibió ${args.length}`,
        linea
      );
    }
    const entorno = nuevoEntorno(f.cierre);
    entorno.localNames = f.locales;
    entorno.funcNombre = f.nombre;
    f.params.forEach((p, i) => entornoSet(entorno, p, args[i]));
    const senal = this.ejecutarBloque(f.cuerpo, entorno);
    if (senal instanceof SenalRetorno) return senal.valor;
    if (senal instanceof SenalSalto) {
      throw new PyError(`«${senal.salto}» fuera de un bucle`, senal.num);
    }
    return null;
  }
}

function igualValor(a, b) {
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    if (typeof a !== typeof b) return false;
    return a === b;
  }
  if (a instanceof Diccionario || b instanceof Diccionario) {
    if (!(a instanceof Diccionario && b instanceof Diccionario)) return false;
    if (a.pares.size !== b.pares.size) return false;
    for (const [k, v] of a.pares) {
      if (!b.pares.has(k) || !igualValor(v, b.pares.get(k))) return false;
    }
    return true;
  }
  if (typeof a !== typeof b) return false;
  if (typeof a === 'number' || typeof a === 'string') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => igualValor(v, b[i]));
  }
  return a === b;
}

/* Exportación para pruebas en Node */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PyError, parsear, Interprete, formatear, esVerdadero };
}