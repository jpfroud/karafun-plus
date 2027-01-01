// Lit et touche une application du Mac par l'accessibilité (JXA, osascript).
//   osascript -l JavaScript ecran.js <application> voir
//   osascript -l JavaScript ecran.js <application> menus
//   osascript -l JavaScript ecran.js <application> toucher <expression régulière> [rôle]
//   osascript -l JavaScript ecran.js <application> code
// Tout nombre de six chiffres est masqué : c'est la forme du code de télécommande. Seul « code »
// le rend, pour une variable du shell, jamais pour l'écran ; rien s'il n'y en a pas un seul.
/* global Application, delay */
const masquer = texte => String(texte).replace(/\d{6}/g, '••••••');

// Une visite qui rend `false` arrête tout le parcours : un seul élément touché.
function parcourir(element, visite, chemin = [], reste = { nombre: 900 }) {
  if (chemin.length > 14 || reste.nombre <= 0) return true;
  let enfants = [];
  try { enfants = element.uiElements(); } catch { return true; }
  for (let i = 0; i < enfants.length && reste.nombre > 0; i++) {
    reste.nombre--;
    const lu = {};
    for (const champ of ['role', 'name', 'description', 'title', 'value', 'help', 'enabled', 'position', 'size']) {
      // Une valeur illisible (objet d'une autre application) ne se convertit pas en texte.
      try { const v = enfants[i][champ](); if (v !== null && v !== '' && v !== undefined && JSON.stringify(v) !== undefined && String(v)) lu[champ] = v; } catch { /* champ absent */ }
    }
    if (visite(enfants[i], lu, chemin) === false) return false;
    if (!parcourir(enfants[i], visite, [...chemin, i], reste)) return false;
  }
  return true;
}

// eslint-disable-next-line no-unused-vars -- appelée par osascript
function run([nom, action, motif, role]) {
  const systeme = Application('System Events');
  const app = systeme.processes.byName(nom);
  if (!app.exists()) return `${nom} : processus absent`;
  const lignes = [];
  const libelle = lu => ['name', 'title', 'description', 'value', 'help'].filter(c => lu[c] !== undefined).map(c => `${c}=${JSON.stringify(masquer(lu[c])).slice(0, 120)}`).join(' ');
  if (action === 'voir') {
    const fenetres = app.windows();
    lignes.push(`${nom} : ${fenetres.length} fenêtre(s)`);
    for (const fenetre of fenetres) {
      // Le panneau de la Télécommande est une fenêtre sans nom : la lire rend une erreur.
      const lire = champ => { try { return fenetre[champ](); } catch { return null; } };
      lignes.push(`FENÊTRE ${masquer(lire('name') ?? 'sans nom')} ${JSON.stringify(lire('position'))} ${JSON.stringify(lire('size'))}`);
      parcourir(fenetre, (_, lu, chemin) => { lignes.push(`${'  '.repeat(chemin.length + 1)}${lu.role} ${libelle(lu)}${lu.enabled === false ? ' (grisé)' : ''} ${JSON.stringify(lu.position)} ${JSON.stringify(lu.size)}`); });
    }
  } else if (action === 'menus') {
    for (const titre of app.menuBars[0].menuBarItems()) {
      lignes.push(`MENU ${titre.name()} ${JSON.stringify(titre.position())}`);
      try {
        for (const ligne of titre.menus[0].menuItems()) {
          let coche = ''; try { coche = ligne.attributes.byName('AXMenuItemMarkChar').value() ? ' [coché]' : ''; } catch { /* pas de coche */ }
          lignes.push(`  ${masquer(ligne.name() || '────')}${coche}${ligne.enabled() ? '' : ' (grisé)'}`);
        }
      } catch { /* menu vide */ }
    }
  } else if (action === 'code') {
    const codes = new Set();
    for (const fenetre of app.windows()) {
      parcourir(fenetre, (_, lu) => { for (const [, code] of String(lu.value ?? '').matchAll(/karafun\.\w+\/(\d{6})(?!\d)/g)) codes.add(code); });
    }
    return codes.size === 1 ? [...codes][0] : '';
  } else if (action === 'toucher') {
    const cherche = new RegExp(motif, 'i');
    let touche = null;
    for (const fenetre of app.windows()) {
      parcourir(fenetre, (element, lu) => {
        if (role ? lu.role !== role : !/^AX(?:Button|CheckBox|RadioButton|Switch|Link|MenuButton|PopUpButton|StaticText|Group|Image)$/.test(lu.role)) return true;
        if (!cherche.test([lu.name, lu.title, lu.description, lu.help, lu.role === 'AXStaticText' ? lu.value : ''].filter(Boolean).join(' | '))) return true;
        touche = `${lu.role} ${libelle(lu)}`;
        try { element.actions.byName('AXPress').perform(); } catch { element.click(); }
        return false;
      });
      if (touche) break;
    }
    lignes.push(touche ? `TOUCHÉ ${touche}` : `RIEN pour /${motif}/`);
    delay(2);
  }
  return lignes.join('\n');
}
