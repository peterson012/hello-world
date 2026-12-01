'use strict';

const APP_VERSION = '1.0.0';
const STORE_KEY = 'rotulo.v1';
const OFF_FIELDS = [
  'code', 'product_name', 'product_name_pt', 'generic_name_pt', 'brands',
  'image_front_small_url', 'image_front_url', 'nutriments', 'serving_size', 'serving_quantity',
  'ingredients_text_pt', 'ingredients_text', 'allergens_tags',
].join(',');
const ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.23.0/umd/index.min.js';
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';

const NUTRIENTS = [
  { key: 'kcal', label: 'Calorias', unit: 'kcal', dec: 0 },
  { key: 'carb', label: 'Carboidratos', unit: 'g', dec: 1 },
  { key: 'sugar', label: 'Açúcares totais', unit: 'g', dec: 1, sub: true },
  { key: 'prot', label: 'Proteínas', unit: 'g', dec: 1 },
  { key: 'fat', label: 'Gorduras totais', unit: 'g', dec: 1 },
  { key: 'satfat', label: 'Gorduras saturadas', unit: 'g', dec: 1, sub: true },
  { key: 'fiber', label: 'Fibras', unit: 'g', dec: 1 },
  { key: 'sodium', label: 'Sódio', unit: 'mg', dec: 0 },
];
const KEYS = NUTRIENTS.map(n => n.key);

/* ---------------- Armazenamento ---------------- */

const emptyDb = () => ({ products: {}, log: [], goals: {} });

const loadDb = () => {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyDb();
    return { ...emptyDb(), ...JSON.parse(raw) };
  } catch {
    return emptyDb();
  }
};

let db = loadDb();

const saveDb = () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(db));
  } catch {
    toast('Não foi possível salvar (armazenamento cheio?)');
  }
};

/* ---------------- Utilidades ---------------- */

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const fmt = (v, dec = 1) => (v === null || v === undefined) ? '—'
  : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: dec });
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayIso = () => isoDate(new Date());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

let toastTimer;
const toast = msg => {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
};

const loadScript = src => new Promise((resolve, reject) => {
  if (document.querySelector(`script[src="${src}"]`)) return resolve();
  const s = document.createElement('script');
  s.src = src;
  s.onload = resolve;
  s.onerror = () => reject(new Error('Falha ao carregar ' + src));
  document.head.appendChild(s);
});

/** Macros de uma quantidade (g) a partir dos valores por 100 g. */
const scale = (per100, grams) => {
  const out = {};
  for (const k of KEYS) out[k] = per100?.[k] == null ? null : per100[k] * grams / 100;
  return out;
};

const calcHtml = m => `
  <div><b>${fmt(m.kcal, 0)}</b><small>kcal</small></div>
  <div class="c-prot"><b>${fmt(m.prot)}</b><small>prot (g)</small></div>
  <div class="c-carb"><b>${fmt(m.carb)}</b><small>carb (g)</small></div>
  <div class="c-fat"><b>${fmt(m.fat)}</b><small>gord (g)</small></div>`;

/* ---------------- Navegação ---------------- */

const TITLES = { hoje: 'Hoje', scan: 'Escanear', produtos: 'Produtos', ajustes: 'Ajustes' };
let currentView = 'hoje';

const go = view => {
  if (!TITLES[view]) view = 'hoje';
  currentView = view;
  for (const v of Object.keys(TITLES)) $('#view-' + v).hidden = v !== view;
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.go === view));
  $('#title').textContent = TITLES[view];
  if (view !== 'scan') stopCamera();
  if (view === 'hoje') renderDay();
  if (view === 'produtos') renderProducts();
  if (view === 'ajustes') renderSettings();
  if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
  window.scrollTo(0, 0);
};

document.addEventListener('click', e => {
  const goBtn = e.target.closest('[data-go]');
  if (goBtn) go(goBtn.dataset.go);
  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) closeBtn.closest('dialog').close();
});

// Fecha a folha ao tocar fora dela
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
  if (e.target === d) d.close();
}));

/* ---------------- Dia ---------------- */

let currentDay = todayIso();

const dayLabel = iso => {
  const today = todayIso();
  const d = new Date(iso + 'T12:00:00');
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (iso === today) return 'Hoje';
  if (iso === isoDate(y)) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
};

const shiftDay = delta => {
  const d = new Date(currentDay + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  currentDay = isoDate(d);
  renderDay();
};

const dayTotals = iso => {
  const t = Object.fromEntries(KEYS.map(k => [k, 0]));
  for (const e of db.log) {
    if (e.date !== iso) continue;
    for (const k of KEYS) t[k] += e.macros?.[k] || 0;
  }
  return t;
};

const setBar = (id, value, goal) => {
  const el = $(id);
  // Sem meta: a barra mostra a fração de cada macro no total de gramas de macros.
  el.style.width = Math.min(100, goal ? (value / goal) * 100 : value) + '%';
};

const renderDay = () => {
  $('#day-label').textContent = dayLabel(currentDay);
  $('#day-next').disabled = currentDay >= todayIso();

  const t = dayTotals(currentDay);
  const g = db.goals || {};
  $('#t-kcal').textContent = fmt(t.kcal, 0);
  $('#t-kcal-goal').textContent = g.kcal ? `meta ${fmt(g.kcal, 0)} · faltam ${fmt(Math.max(0, g.kcal - t.kcal), 0)}` : '';
  const macroSum = t.prot + t.carb + t.fat || 1;
  for (const k of ['prot', 'carb', 'fat']) {
    $('#t-' + k).textContent = g[k] ? `${fmt(t[k], 0)}/${fmt(g[k], 0)} g` : `${fmt(t[k])} g`;
    setBar('#b-' + k, g[k] ? t[k] : (t[k] / macroSum) * 100, g[k]);
  }
  $('#t-fiber').textContent = fmt(t.fiber) + ' g';
  $('#t-sugar').textContent = fmt(t.sugar) + ' g';
  $('#t-sodium').textContent = fmt(t.sodium, 0) + ' mg';

  const entries = db.log.filter(e => e.date === currentDay).sort((a, b) => a.ts - b.ts);
  const box = $('#day-entries');
  if (!entries.length) {
    box.innerHTML = '<p class="empty">Nada registrado neste dia.</p>';
    return;
  }
  const meals = [...new Set(entries.map(e => e.meal))];
  box.innerHTML = meals.map(meal => {
    const items = entries.filter(e => e.meal === meal);
    const kc = items.reduce((s, e) => s + (e.macros?.kcal || 0), 0);
    return `<div class="meal"><h3><span>${esc(meal)}</span><span>${fmt(kc, 0)} kcal</span></h3>` +
      items.map(e => `
        <button class="entry" data-entry="${e.id}">
          <span class="nm"><b>${esc(e.name)}</b><small>${fmt(e.grams, 0)} g · P ${fmt(e.macros.prot)} · C ${fmt(e.macros.carb)} · G ${fmt(e.macros.fat)}</small></span>
          <span class="kc">${fmt(e.macros.kcal, 0)} kcal</span>
        </button>`).join('') + '</div>';
  }).join('');
};

$('#day-prev').onclick = () => shiftDay(-1);
$('#day-next').onclick = () => shiftDay(1);
$('#day-label').onclick = () => { currentDay = todayIso(); renderDay(); };

/* Editar registro */
let editingEntry = null;
$('#day-entries').addEventListener('click', e => {
  const b = e.target.closest('[data-entry]');
  if (!b) return;
  editingEntry = db.log.find(x => x.id === b.dataset.entry);
  if (!editingEntry) return;
  $('#e-name').textContent = editingEntry.name;
  $('#e-grams').value = editingEntry.grams;
  updateEntryCalc();
  $('#sheet-entry').showModal();
});

const entryPer100 = entry => {
  const p = db.products[entry.code];
  if (p?.per100) return p.per100;
  // Produto removido: reconstrói a partir do próprio registro
  const out = {};
  for (const k of KEYS) out[k] = entry.macros[k] == null ? null : entry.macros[k] * 100 / (entry.grams || 1);
  return out;
};

const updateEntryCalc = () => {
  const g = num($('#e-grams').value) || 0;
  $('#e-calc').innerHTML = calcHtml(scale(entryPer100(editingEntry), g));
};
$('#e-grams').oninput = updateEntryCalc;
$('#e-save').onclick = () => {
  const g = num($('#e-grams').value);
  if (!g || g <= 0) return toast('Informe a quantidade');
  editingEntry.macros = scale(entryPer100(editingEntry), g);
  editingEntry.grams = g;
  saveDb();
  $('#sheet-entry').close();
  renderDay();
};
$('#e-del').onclick = () => {
  db.log = db.log.filter(x => x.id !== editingEntry.id);
  saveDb();
  $('#sheet-entry').close();
  renderDay();
  toast('Registro excluído');
};

/* ---------------- Open Food Facts ---------------- */

const pickNutr = (n, base) => {
  const g = k => num(n?.[`${k}_${base}`]);
  let kcal = g('energy-kcal');
  if (kcal === null && g('energy') !== null) kcal = g('energy') / 4.184; // energy vem em kJ
  const sodiumG = g('sodium') ?? (g('salt') !== null ? g('salt') / 2.5 : null);
  return {
    kcal,
    carb: g('carbohydrates'),
    sugar: g('sugars'),
    prot: g('proteins'),
    fat: g('fat'),
    satfat: g('saturated-fat'),
    fiber: g('fiber'),
    sodium: sodiumG === null ? null : sodiumG * 1000,
  };
};

const hasMacros = per100 => per100 && ['kcal', 'carb', 'prot', 'fat'].some(k => per100[k] !== null && per100[k] !== undefined);

const fromOff = (code, p) => {
  let per100 = pickNutr(p.nutriments, '100g');
  const servingG = num(p.serving_quantity);
  // Alguns produtos só têm valores por porção
  if (!hasMacros(per100) && servingG) {
    const ps = pickNutr(p.nutriments, 'serving');
    if (hasMacros(ps)) per100 = scale(ps, 100 * 100 / servingG);
  }
  return {
    code,
    name: (p.product_name_pt || p.product_name || p.generic_name_pt || '').trim() || 'Produto sem nome',
    brand: (p.brands || '').split(',')[0].trim(),
    image: p.image_front_small_url || p.image_front_url || '',
    per100: hasMacros(per100) ? per100 : null,
    servingG: servingG || null,
    servingLabel: p.serving_size || '',
    ingredients: (p.ingredients_text_pt || p.ingredients_text || '').trim(),
    allergens: (p.allergens_tags || []).map(t => t.replace(/^\w\w:/, '').replace(/-/g, ' ')),
    source: 'off',
    updatedAt: Date.now(),
  };
};

const lookup = async code => {
  code = String(code).replace(/\D/g, '');
  if (code.length < 6) return toast('Código inválido');

  const local = db.products[code];
  if (local && (local.source === 'manual' || local.per100)) return openProduct(code);

  if (!navigator.onLine) {
    if (local) return openProduct(code);
    toast('Sem internet. Cadastre manualmente.');
    return openForm({ code });
  }

  setScanStatus('Buscando ' + code + '…');
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${OFF_FIELDS}`);
    if (res.status === 404) throw Object.assign(new Error('notfound'), { notFound: true });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.status !== 1 || !data.product) throw Object.assign(new Error('notfound'), { notFound: true });
    db.products[code] = fromOff(code, data.product);
    saveDb();
    setScanStatus('Encontrado!');
    openProduct(code);
  } catch (err) {
    if (err.notFound) {
      setScanStatus('Produto não encontrado');
      openForm({ code }, 'Não encontrei esse código no Open Food Facts. Cadastre os dados do rótulo (pode usar a foto da tabela).');
    } else {
      setScanStatus('Erro na busca');
      if (local) return openProduct(code);
      toast('Erro ao buscar. Tente de novo ou cadastre manualmente.');
    }
  }
};

/* ---------------- Folha do produto ---------------- */

let currentProduct = null;

const openProduct = code => {
  const p = db.products[code];
  if (!p) return;
  currentProduct = p;
  $('#p-name').textContent = p.name;
  $('#p-brand').textContent = p.brand || '';
  $('#p-code').textContent = (p.code.startsWith('m-') ? 'sem código' : p.code) + (p.source === 'manual' ? ' · cadastro manual' : ' · Open Food Facts');
  const img = $('#p-img');
  img.hidden = !p.image;
  if (p.image) img.src = p.image;

  const warn = $('#p-warn');
  warn.hidden = !!p.per100;
  warn.textContent = 'Esse produto está na base, mas sem a tabela nutricional. Toque em “Editar dados” para completar com o rótulo.';

  const serv = p.servingG;
  $('#p-serv-h').textContent = serv ? `porção (${fmt(serv)} g)` : 'porção';
  $('#p-table').innerHTML = NUTRIENTS.map(n => {
    const v = p.per100?.[n.key];
    const vs = v == null || !serv ? null : v * serv / 100;
    return `<tr><td class="${n.sub ? 'sub' : ''}">${n.label}</td><td>${v == null ? '—' : fmt(v, n.dec) + ' ' + n.unit}</td><td>${vs == null ? '—' : fmt(vs, n.dec) + ' ' + n.unit}</td></tr>`;
  }).join('');

  const chips = [];
  if (serv) chips.push([serv, `1 porção (${fmt(serv)} g)`], [serv * 2, '2 porções']);
  chips.push([50, '50 g'], [100, '100 g'], [200, '200 g']);
  $('#p-chips').innerHTML = chips.map(([g, l]) => `<button type="button" data-g="${g}">${l}</button>`).join('');
  $('#p-grams').value = serv || 100;
  $('#p-meal').value = guessMeal();
  updateProductCalc();

  const hasIngr = p.ingredients || p.allergens?.length;
  $('#p-ingr-box').hidden = !hasIngr;
  $('#p-ingr').textContent = p.ingredients ? 'Ingredientes: ' + p.ingredients : '';
  $('#p-allerg').textContent = p.allergens?.length ? 'Alérgenos: ' + p.allergens.join(', ') : '';
  $('#p-add').disabled = !p.per100;

  stopCamera();
  if (!$('#sheet-product').open) $('#sheet-product').showModal();
};

const guessMeal = () => {
  const h = new Date().getHours();
  if (h < 10) return 'Café da manhã';
  if (h < 15) return 'Almoço';
  if (h < 18) return 'Lanche';
  if (h < 22) return 'Jantar';
  return 'Ceia';
};

const updateProductCalc = () => {
  const g = num($('#p-grams').value) || 0;
  $('#p-calc').innerHTML = calcHtml(scale(currentProduct?.per100, g));
};

$('#p-grams').oninput = updateProductCalc;
$('#p-chips').onclick = e => {
  const b = e.target.closest('[data-g]');
  if (!b) return;
  $('#p-grams').value = +(+b.dataset.g).toFixed(1);
  updateProductCalc();
};

$('#p-add').onclick = () => {
  const p = currentProduct;
  const g = num($('#p-grams').value);
  if (!p?.per100) return;
  if (!g || g <= 0) return toast('Informe a quantidade');
  // Se estiver vendo outro dia, registra nele; senão, hoje
  const date = currentView === 'hoje' ? currentDay : todayIso();
  db.log.push({
    id: uid(), ts: Date.now(), date, meal: $('#p-meal').value,
    code: p.code, name: p.name, grams: g, macros: scale(p.per100, g),
  });
  p.lastUsed = Date.now();
  saveDb();
  $('#sheet-product').close();
  if (date !== currentDay) currentDay = date;
  go('hoje');
  toast(`${p.name} adicionado`);
};

$('#p-edit').onclick = () => {
  $('#sheet-product').close();
  openForm(currentProduct);
};

$('#p-del').onclick = () => {
  if (!confirmAction('Remover este produto dos salvos? Os registros do dia continuam.')) return;
  delete db.products[currentProduct.code];
  saveDb();
  $('#sheet-product').close();
  if (currentView === 'produtos') renderProducts();
  toast('Produto removido');
};

const confirmAction = msg => window.confirm(msg);

/* ---------------- Formulário manual + OCR ---------------- */

let formOriginalCode = null;

const openForm = (p = {}, hint = '') => {
  const f = $('#prod-form');
  f.reset();
  formOriginalCode = p.code || null;
  $('#f-title').textContent = p.name ? 'Editar produto' : 'Cadastrar produto';
  $('#f-hint').textContent = hint;
  $('#f-hint').hidden = !hint;
  $('#f-ocr-status').textContent = '';
  $('#f-ocr-raw-box').hidden = true;
  f.code.value = p.code && !String(p.code).startsWith('m-') ? p.code : '';
  f.code.readOnly = !!(p.code && !String(p.code).startsWith('m-') && p.source === 'off');
  f.name.value = p.name && p.name !== 'Produto sem nome' ? p.name : '';
  f.brand.value = p.brand || '';
  f.servingG.value = p.servingG ?? '';
  for (const k of KEYS) f[k].value = p.per100?.[k] == null ? '' : +p.per100[k].toFixed(2);
  stopCamera();
  $('#sheet-form').showModal();
};

$('#add-nocode').onclick = () => openForm({});

$('#prod-form').onsubmit = e => {
  e.preventDefault();
  const f = e.target;
  const base = f.base.value;
  const servingG = num(f.servingG.value);
  if (base === 'serving' && !servingG) return toast('Informe o tamanho da porção em gramas');

  const factor = base === 'serving' ? 100 / servingG : 1;
  const per100 = {};
  for (const k of KEYS) {
    const v = num(f[k].value);
    per100[k] = v === null ? null : v * factor;
  }
  if (!hasMacros(per100)) return toast('Preencha pelo menos calorias ou um macro');

  const code = f.code.value.replace(/\D/g, '') || formOriginalCode || 'm-' + uid();
  const prev = db.products[formOriginalCode] || db.products[code] || {};
  const product = {
    ...prev,
    code,
    name: f.name.value.trim(),
    brand: f.brand.value.trim(),
    servingG,
    per100,
    source: prev.source === 'off' ? 'off' : 'manual',
    edited: true,
    updatedAt: Date.now(),
  };
  if (formOriginalCode && formOriginalCode !== code) delete db.products[formOriginalCode];
  db.products[code] = product;
  saveDb();
  $('#sheet-form').close();
  openProduct(code);
};

/* OCR da tabela nutricional */
$('#f-ocr-btn').onclick = () => $('#f-ocr-file').click();
$('#f-ocr-file').onchange = async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const status = $('#f-ocr-status');
  try {
    status.textContent = 'Carregando leitor de texto (só demora na primeira vez)…';
    await loadScript(TESSERACT_URL);
    const img = await downscale(file, 1800);
    const worker = await Tesseract.createWorker('por', 1, {
      logger: m => { if (m.status === 'recognizing text') status.textContent = `Lendo… ${Math.round(m.progress * 100)}%`; },
    });
    const { data } = await worker.recognize(img);
    await worker.terminate();
    $('#f-ocr-raw').textContent = data.text;
    $('#f-ocr-raw-box').hidden = false;
    const parsed = parseLabel(data.text);
    const f = $('#prod-form');
    let filled = 0;
    for (const k of KEYS) if (parsed.values[k] != null) { f[k].value = parsed.values[k]; filled++; }
    if (parsed.servingG && !f.servingG.value) f.servingG.value = parsed.servingG;
    f.base.value = parsed.base;
    status.textContent = filled
      ? `Li ${filled} valor(es), considerando ${parsed.base === '100' ? '100 g' : 'a porção'}. Confira com o rótulo antes de salvar.`
      : 'Não consegui ler os valores. Tente uma foto mais próxima, reta e bem iluminada, ou digite.';
  } catch (err) {
    console.error(err);
    status.textContent = navigator.onLine
      ? 'Falhou a leitura da foto. Tente de novo ou digite os valores.'
      : 'Na primeira vez a leitura por foto precisa de internet.';
  }
};

const downscale = (file, max) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    const r = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * r);
    c.height = Math.round(img.height * r);
    const ctx = c.getContext('2d');
    ctx.filter = 'grayscale(1) contrast(1.3)';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src);
    resolve(c);
  };
  img.onerror = reject;
  img.src = URL.createObjectURL(file);
});

/**
 * Interpreta o texto de uma tabela nutricional brasileira.
 * Rótulo novo (RDC 429): colunas "100 g | porção | %VD" → usa a 1ª coluna (100 g).
 * Rótulo antigo: só "quantidade por porção | %VD" → usa a porção.
 */
const parseLabel = text => {
  const norm = text.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[|]/g, ' ')
    .replace(/\bo(?=[.,]?\d)/g, '0') // "O,5" lido como letra
    .replace(/(\d)\s*,\s*(\d)/g, '$1.$2');
  const lines = norm.split('\n').map(l => l.trim()).filter(Boolean);

  const has100 = /\b100\s*(g|ml)\b/.test(norm.slice(0, 400)) || /por\s*100/.test(norm);
  const base = has100 ? '100' : 'serving';

  let servingG = null;
  const sm = norm.match(/porc[a-z]*\s*(?:de|:)?\s*(\d+(?:\.\d+)?)\s*(g|ml)\b/);
  if (sm) servingG = parseFloat(sm[1]);

  const rules = [
    ['kcal', /valor\s*energ|energia|calorias/],
    ['carb', /carboidrat/],
    ['sugar', /acucares\s*totais|acucares(?!\s*adic)/],
    ['prot', /protei/],
    ['satfat', /saturad/],
    ['fat', /gorduras?\s*tota|lipidios/],
    ['fiber', /fibra/],
    ['sodium', /sodio/],
  ];

  const values = {};
  for (const [key, re] of rules) {
    const line = lines.find(l => re.test(l) && /\d/.test(l) && !(key === 'fat' && /saturad|trans/.test(l)));
    if (!line) continue;
    const after = line.slice(line.search(re));
    let v = null;
    if (key === 'kcal') {
      const m = after.match(/(\d+(?:\.\d+)?)\s*kcal/);
      if (m) v = parseFloat(m[1]);
    }
    if (v === null) {
      const nums = [...after.matchAll(/(\d+(?:\.\d+)?)/g)].map(m => parseFloat(m[1]));
      v = nums.length ? nums[0] : null;
    }
    if (v !== null && Number.isFinite(v)) values[key] = v;
  }
  return { values, base, servingG };
};

/* ---------------- Câmera / leitura de código ---------------- */

let stream = null;
let scanLoop = null;
let zxingReader = null;
let lastCode = null;

const setScanStatus = msg => { $('#scan-status').textContent = msg; };

const onDetected = code => {
  if (!code || code === lastCode) return;
  lastCode = code;
  if (navigator.vibrate) navigator.vibrate(80);
  stopCamera();
  $('#code-input').value = code;
  lookup(code);
};

const startCamera = async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    return setScanStatus('Câmera indisponível neste navegador. Digite o código.');
  }
  lastCode = null;
  const video = $('#video');
  try {
    if ('BarcodeDetector' in window) {
      const formats = await BarcodeDetector.getSupportedFormats();
      const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter(f => formats.includes(f));
      if (wanted.length) {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        video.srcObject = stream;
        await video.play();
        const detector = new BarcodeDetector({ formats: wanted });
        setScanStatus('Aponte para o código de barras');
        const tick = async () => {
          if (!stream) return;
          try {
            const codes = await detector.detect(video);
            if (codes.length) return onDetected(codes[0].rawValue);
          } catch { /* quadro ainda não pronto */ }
          scanLoop = setTimeout(tick, 200);
        };
        tick();
        afterStart();
        return;
      }
    }
    // Plano B: ZXing (navegadores sem BarcodeDetector)
    setScanStatus('Carregando leitor…');
    await loadScript(ZXING_URL);
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E]);
    zxingReader = new ZXing.BrowserMultiFormatReader(hints, 250);
    await zxingReader.decodeFromConstraints({ video: { facingMode: 'environment' } }, video, result => {
      if (result) onDetected(result.getText());
    });
    stream = video.srcObject;
    setScanStatus('Aponte para o código de barras');
    afterStart();
  } catch (err) {
    console.error(err);
    stopCamera();
    setScanStatus(err.name === 'NotAllowedError' ? 'Permissão da câmera negada. Libere nas configurações do site.' : 'Não consegui abrir a câmera. Digite o código.');
  }
};

const afterStart = () => {
  $('#cam-toggle').textContent = 'Fechar câmera';
  const track = stream?.getVideoTracks?.()[0];
  const caps = track?.getCapabilities?.() || {};
  $('#torch').hidden = !caps.torch;
};

let torchOn = false;
$('#torch').onclick = async () => {
  const track = stream?.getVideoTracks?.()[0];
  if (!track) return;
  torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch { torchOn = false; }
};

const stopCamera = () => {
  clearTimeout(scanLoop);
  scanLoop = null;
  if (zxingReader) { try { zxingReader.reset(); } catch { /* ok */ } zxingReader = null; }
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  const v = $('#video');
  if (v) v.srcObject = null;
  $('#cam-toggle').textContent = 'Abrir câmera';
  $('#torch').hidden = true;
  torchOn = false;
};

$('#cam-toggle').onclick = () => (stream ? stopCamera() : startCamera());
$('#code-form').onsubmit = e => {
  e.preventDefault();
  lookup($('#code-input').value);
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });

/* ---------------- Produtos salvos ---------------- */

const renderProducts = () => {
  const q = $('#prod-search').value.trim().toLowerCase();
  const list = Object.values(db.products)
    .filter(p => !q || (p.name + ' ' + p.brand + ' ' + p.code).toLowerCase().includes(q))
    .sort((a, b) => (b.lastUsed || b.updatedAt || 0) - (a.lastUsed || a.updatedAt || 0));
  $('#prod-list').innerHTML = list.length ? list.map(p => `
    <button class="prod-item" data-code="${esc(p.code)}">
      ${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : '<span class="ph">🍽️</span>'}
      <span class="nm"><b>${esc(p.name)}</b><small>${esc(p.brand || '')}${p.per100 ? ` · ${fmt(p.per100.kcal, 0)} kcal/100 g` : ' · sem tabela'}</small></span>
    </button>`).join('')
    : `<p class="empty">${q ? 'Nada encontrado.' : 'Os produtos que você escanear ou cadastrar aparecem aqui.'}</p>`;
};
$('#prod-search').oninput = renderProducts;
$('#prod-list').onclick = e => {
  const b = e.target.closest('[data-code]');
  if (b) openProduct(b.dataset.code);
};

/* ---------------- Ajustes ---------------- */

const renderSettings = () => {
  const f = $('#goals-form');
  for (const k of ['kcal', 'prot', 'carb', 'fat']) f[k].value = db.goals?.[k] ?? '';
  $('#version').textContent = `Versão ${APP_VERSION} · ${Object.keys(db.products).length} produtos · ${db.log.length} registros`;
};

$('#goals-form').onsubmit = e => {
  e.preventDefault();
  const f = e.target;
  db.goals = {};
  for (const k of ['kcal', 'prot', 'carb', 'fat']) {
    const v = num(f[k].value);
    if (v) db.goals[k] = v;
  }
  saveDb();
  toast('Metas salvas');
};

$('#export').onclick = () => {
  const blob = new Blob([JSON.stringify(db, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rotulo-backup-${todayIso()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

$('#import').onchange = async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.products !== 'object' || !Array.isArray(data.log)) throw new Error('formato');
    if (!confirmAction('Juntar o backup com os dados atuais?')) return;
    db.products = { ...db.products, ...data.products };
    const ids = new Set(db.log.map(x => x.id));
    db.log.push(...data.log.filter(x => !ids.has(x.id)));
    if (data.goals && !Object.keys(db.goals).length) db.goals = data.goals;
    saveDb();
    renderSettings();
    toast('Backup importado');
  } catch {
    toast('Arquivo de backup inválido');
  }
};

$('#wipe').onclick = () => {
  if (!confirmAction('Apagar TODOS os produtos e registros deste aparelho?')) return;
  db = emptyDb();
  saveDb();
  renderSettings();
  toast('Dados apagados');
};

/* ---------------- Online/offline + SW ---------------- */

const updateNet = () => { $('#net').hidden = navigator.onLine; };
window.addEventListener('online', updateNet);
window.addEventListener('offline', updateNet);
updateNet();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

window.addEventListener('hashchange', () => go(location.hash.slice(1)));
go(location.hash.slice(1) || 'hoje');

// Exposto para testes
window.__rotulo = { parseLabel, fromOff, scale };
