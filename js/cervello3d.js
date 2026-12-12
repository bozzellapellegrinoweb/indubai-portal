/**
 * Il cervello di "Chiedi a Pellegrino", in tre dimensioni.
 *
 * Prima era un disegnino piatto da 104 pixel: diceva "sto pensando" e
 * basta. Questa e' la prima cosa che si vede aprendo la pagina, e una
 * pagina che chiede di fidarsi di quello che sa deve sembrare viva.
 *
 * Com'e' fatto. Una nuvola di punti sulla superficie di un ellissoide
 * deformato: le bozze dei giri sono due seni sovrapposti sul raggio, il
 * solco in mezzo e' una depressione attorno al piano x=0, e dietro in
 * basso c'e' il cervelletto, che e' quello che rende la sagoma
 * riconoscibile — senza, e' una patata. I punti vicini sono uniti da
 * segmenti, e lungo quei segmenti corrono le scariche.
 *
 * Una scarica e' un fronte sferico che parte da un punto a caso e si
 * allarga: ogni segmento si accende quando il fronte gli passa sopra. E'
 * questo che si legge come un pensiero che si propaga, invece che come
 * luci che lampeggiano a caso.
 *
 * Due stati: a riposo gira piano e si accende di rado; mentre il bot
 * pensa gira un po' di piu' e le scariche si infittiscono. Lo stato lo
 * decide la pagina, non il caso, come la stanza della Regia.
 *
 * Se three.js non arriva o WebGL non c'e', questo modulo non parte e la
 * pagina tiene il disegno piatto di prima. Una scatola vuota al posto
 * del cervello sarebbe peggio del cervello piccolo.
 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js';

// Sul colore della pagina, non su un riquadro nero: un rettangolo scuro
// in mezzo a una pagina chiara e' una toppa, si vede che e' incollato.
//
// Cambia tutto il resto di conseguenza. Il verde acceso serviva a
// brillare sul nero; qui brucerebbe. I fili a riposo sono un grigio
// caldo appena percettibile, le scariche un verde pieno che si stacca
// senza gridare, e la somma additiva lascia il posto alla trasparenza
// normale, perche' sommare luce su un fondo chiaro sbianca e basta.
const VERDE = new THREE.Color('#15a44f');
const SPENTO = new THREE.Color('#bfbdb4');
const FONDO = 0xf6f5f1;

/** Un numero pseudo-casuale ripetibile: la stessa sagoma a ogni visita. */
function dado(seme) {
  let s = seme >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** La superficie del cervello. Restituisce i punti, gia' in scala. */
function sagoma(quanti, rnd) {
  const punti = [];

  const corteccia = Math.round(quanti * 0.90);
  for (let i = 0; i < corteccia; i++) {
    // Distribuzione uniforme sulla sfera, se no i poli si affollano.
    const z = rnd() * 2 - 1;
    const t = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    let x = r * Math.cos(t), y = r * Math.sin(t), zz = z;

    // I giri: due onde sovrapposte, di periodo diverso cosi' non si
    // vede la griglia.
    const giri = 1
      + 0.085 * Math.sin(6.0 * Math.atan2(y, x)) * Math.sin(4.5 * Math.acos(zz))
      + 0.050 * Math.sin(9.5 * Math.acos(zz));

    // Gli assi contano piu' di tutto il resto: x e' avanti-indietro ed
    // e' l'asse lungo, y l'altezza, z la larghezza fra i due emisferi.
    // Prima l'asse lungo era z e la camera ci guardava dentro in asse,
    // cioe' la vista in cui un cervello sembra una patata.
    let px = x * giri * 1.26;
    let py = y * giri * 0.84;
    let pz = zz * giri * 0.92;

    // Il solco fra gli emisferi, sul piano z=0: i punti si scansano, e
    // quelli che restano vicini si abbassano — una valle, non un taglio.
    const vicino = Math.exp(-(pz * pz) / 0.014);
    pz = pz >= 0 ? pz * 0.92 + 0.06 : pz * 0.92 - 0.06;
    py -= vicino * 0.17;

    // Il lobo frontale si assottiglia e si abbassa: e' la parte che da'
    // il profilo.
    const avanti = Math.max(0, px);
    py *= 1 - 0.16 * avanti * avanti;
    pz *= 1 - 0.20 * avanti * avanti;

    punti.push(new THREE.Vector3(px, py, pz));
  }

  // Il cervelletto: due lobi piccoli, dietro e in basso.
  const cervelletto = quanti - corteccia;
  for (let i = 0; i < cervelletto; i++) {
    const z = rnd() * 2 - 1;
    const t = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    const giri = 1 + 0.11 * Math.sin(11 * t);
    const px = r * Math.cos(t) * giri * 0.30;
    const py = r * Math.sin(t) * giri * 0.26;
    const pz = z * giri * 0.42;
    punti.push(new THREE.Vector3(px - 0.92, py - 0.46, pz));
  }

  return punti;
}

/** Unisce ogni punto ai vicini, senza ripetere la stessa coppia. */
function collega(punti, raggio, maxPerPunto) {
  const coppie = [];
  const r2 = raggio * raggio;
  // Griglia grossolana: con milleduecento punti il confronto di tutti
  // con tutti sarebbe un milione e mezzo di radici quadrate all'avvio.
  const lato = raggio;
  const celle = new Map();
  const chiave = (p) => `${Math.floor(p.x / lato)},${Math.floor(p.y / lato)},${Math.floor(p.z / lato)}`;
  punti.forEach((p, i) => {
    const k = chiave(p);
    if (!celle.has(k)) celle.set(k, []);
    celle.get(k).push(i);
  });

  punti.forEach((p, i) => {
    let fatti = 0;
    const cx = Math.floor(p.x / lato), cy = Math.floor(p.y / lato), cz = Math.floor(p.z / lato);
    for (let dx = -1; dx <= 1 && fatti < maxPerPunto; dx++) {
      for (let dy = -1; dy <= 1 && fatti < maxPerPunto; dy++) {
        for (let dz = -1; dz <= 1 && fatti < maxPerPunto; dz++) {
          const vicini = celle.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!vicini) continue;
          for (const j of vicini) {
            if (j <= i || fatti >= maxPerPunto) continue;
            if (p.distanceToSquared(punti[j]) > r2) continue;
            coppie.push([i, j]);
            fatti++;
          }
        }
      }
    }
  });
  return coppie;
}

export function accendiCervello(tela, opzioni = {}) {
  const fermo = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let resa;
  try {
    resa = new THREE.WebGLRenderer({ canvas: tela, alpha: true, antialias: true });
  } catch (e) {
    return null; // niente WebGL: la pagina tiene il disegno piatto
  }
  resa.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scena = new THREE.Scene();
  // La nebbia e' quello che trasforma la matassa in un volume: i fili
  // dietro sbiadiscono invece di accavallarsi su quelli davanti.
  scena.fog = new THREE.Fog(FONDO, 3.1, 5.8);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  // Tre quarti dall'alto: si vedono insieme il profilo, che e' quello
  // che fa riconoscere un cervello, e il solco in mezzo.
  camera.position.set(1.9, 1.45, 3.5);
  camera.lookAt(0, -0.04, 0);

  const rnd = dado(20261212);
  const QUANTI = opzioni.punti || 1500;
  const punti = sagoma(QUANTI, rnd);
  const coppie = collega(punti, 0.125, 3);

  // ── I punti ────────────────────────────────────────────────────────
  const gp = new THREE.BufferGeometry();
  const posP = new Float32Array(punti.length * 3);
  punti.forEach((p, i) => { posP[i * 3] = p.x; posP[i * 3 + 1] = p.y; posP[i * 3 + 2] = p.z; });
  gp.setAttribute('position', new THREE.BufferAttribute(posP, 3));
  const nuvola = new THREE.Points(gp, new THREE.PointsMaterial({
    color: new THREE.Color('#5b6b60'), size: 0.018, transparent: true, opacity: 0.55,
    sizeAttenuation: true, depthWrite: false, fog: true,
  }));

  // ── I collegamenti, con il colore per vertice ──────────────────────
  const gl = new THREE.BufferGeometry();
  const posL = new Float32Array(coppie.length * 6);
  const colL = new Float32Array(coppie.length * 6);
  const centri = [];
  coppie.forEach(([a, b], k) => {
    const pa = punti[a], pb = punti[b];
    posL.set([pa.x, pa.y, pa.z, pb.x, pb.y, pb.z], k * 6);
    centri.push(new THREE.Vector3((pa.x + pb.x) / 2, (pa.y + pb.y) / 2, (pa.z + pb.z) / 2));
  });
  gl.setAttribute('position', new THREE.BufferAttribute(posL, 3));
  gl.setAttribute('color', new THREE.BufferAttribute(colL, 3));
  const fili = new THREE.LineSegments(gl, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, fog: true,
  }));

  const gruppo = new THREE.Group();
  gruppo.add(nuvola); gruppo.add(fili);
  gruppo.rotation.y = 0.35;
  scena.add(gruppo);

  // ── Le scariche ────────────────────────────────────────────────────
  const scariche = [];
  const nuovaScarica = () => {
    const p = punti[Math.floor(rnd() * punti.length)];
    scariche.push({ o: p.clone(), t: 0, v: 1.5 + rnd() * 0.9 });
  };

  let stato = 'riposo';
  const PASSO = { riposo: 0.055, pensa: 0.016 };   // secondi fra una scarica e l'altra
  const GIRO  = { riposo: 0.10,  pensa: 0.26 };    // radianti al secondo

  let prossima = 0, tempo = 0, vivo = true, visibile = true;

  function dipingi(dt) {
    tempo += dt;
    gruppo.rotation.y += GIRO[stato] * dt;
    gruppo.rotation.z = Math.sin(tempo * 0.22) * 0.05;

    prossima -= dt;
    if (prossima <= 0) { nuovaScarica(); prossima = PASSO[stato] * (6 + rnd() * 8); }

    for (let i = scariche.length - 1; i >= 0; i--) {
      scariche[i].t += dt;
      if (scariche[i].t * scariche[i].v > 3.2) scariche.splice(i, 1);
    }

    // Ogni segmento prende il massimo fra le scariche che lo toccano.
    for (let k = 0; k < centri.length; k++) {
      let acceso = 0;
      for (const s of scariche) {
        const d = centri[k].distanceTo(s.o) - s.t * s.v;
        const f = Math.exp(-(d * d) / 0.016);
        if (f > acceso) acceso = f;
      }
      const r = SPENTO.r + (VERDE.r - SPENTO.r) * acceso;
      const g = SPENTO.g + (VERDE.g - SPENTO.g) * acceso;
      const b = SPENTO.b + (VERDE.b - SPENTO.b) * acceso;
      const o = k * 6;
      colL[o] = colL[o + 3] = r;
      colL[o + 1] = colL[o + 4] = g;
      colL[o + 2] = colL[o + 5] = b;
    }
    gl.attributes.color.needsUpdate = true;

    fili.material.opacity = stato === 'pensa' ? 0.95 : 0.75;
    nuvola.material.opacity = stato === 'pensa' ? 0.7 : 0.5;
  }

  function misura() {
    const l = tela.clientWidth || 240, h = tela.clientHeight || 240;
    resa.setSize(l, h, false);
    camera.aspect = l / h;
    camera.updateProjectionMatrix();
  }

  let ultimo = performance.now();
  function giro(ora) {
    if (!vivo) return;
    const dt = Math.min((ora - ultimo) / 1000, 0.05);
    ultimo = ora;
    if (visibile) { dipingi(dt); resa.render(scena, camera); }
    requestAnimationFrame(giro);
  }

  misura();
  if (fermo) {
    // Chi ha chiesto meno animazioni vede un cervello fermo, non niente.
    for (let i = 0; i < 5; i++) nuovaScarica();
    dipingi(0.3);
    resa.render(scena, camera);
  } else {
    requestAnimationFrame(giro);
  }

  const suRidimensiona = () => misura();
  window.addEventListener('resize', suRidimensiona);
  const suVisibilita = () => {
    visibile = !document.hidden;
    ultimo = performance.now();   // se no al ritorno fa un salto
  };
  document.addEventListener('visibilitychange', suVisibilita);

  return {
    stato(nuovo) { if (nuovo in PASSO) stato = nuovo; },
    spegni() {
      vivo = false;
      window.removeEventListener('resize', suRidimensiona);
      document.removeEventListener('visibilitychange', suVisibilita);
      resa.dispose();
    },
  };
}
