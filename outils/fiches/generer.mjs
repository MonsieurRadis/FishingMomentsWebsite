#!/usr/bin/env node
// Pages espèces du site, générées depuis les fiches à lire de l'app Fishing Moments.
//
// Usage, depuis la racine du site :
//   node outils/fiches/generer.mjs <dossier de l'app>          (ou FM_APP=<dossier de l'app>)
//   node outils/fiches/generer.mjs <dossier de l'app> --check  (n'écrit rien ; échoue si le site diffère)
//
// Lit dans l'app (sans jamais y écrire) :
//   src/data/fiches-a-lire/manifeste.json et langues/{en,fr}.json   les textes (contrat : docs/CONTRAT-FICHES-A-LIRE.md)
//   src/data/i18n-refonte/poissons.js                              les titres des rubriques et des saisons
//   src/data/species/meta.js, scientific-names.js                  les noms affichés par l'app, les noms latins
//   src/ui/species-sheet/sheet-render.js                           les poissons migrateurs (ESPECES_MIGRATRICES)
//   tools/fiches-especes/sources/<id>.json                         les pages citées
//   public/species/<id>/<id>.png                                   les illustrations
// Écrit dans le site (tout est remplacé à chaque passage ; rien ne se retouche à la main) :
//   data/especes/{commun,en,fr,titres}.json, content/species/, content/fr/species/, static/images/species/
//
// Une fiche n'est publiée dans une langue que si elle existe dans cette langue (manifeste) : jamais de texte de repli.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const APP = resolve(args.find(a => !a.startsWith('--')) ?? process.env.FM_APP ?? '');
if (!existsSync(join(APP, 'src/data/fiches-a-lire/manifeste.json'))) {
  console.error('Donner le dossier de l’app : node outils/fiches/generer.mjs <dossier de l’app>');
  process.exit(2);
}

const LANGUES = ['en', 'fr'];
const SAISONS = ['froid', 'montee', 'fraie', 'reprise', 'pleine', 'chaud', 'descente'];
const RUBRIQUES_POISSON = ['aspect', 'taille', 'habitat', 'nourriture'];
const RUBRIQUES_SAISON = ['lecture', 'ou', 'comment', 'attention'];

// Adresses imposées (les redirections de l'ancien blog en dépendent) : liste EN /species/, FR /fr/especes/ ;
// espèce EN /species/<nom anglais en kebab>/, FR /fr/especes/<id de l'app>/.
const ADRESSES = { en: { liste: '/species/', page: slug => `/species/${slug}/` }, fr: { liste: '/fr/especes/', page: (slug, id) => `/fr/especes/${id}/` } };
const FIXEES = { brochet: 'pike', sandre: 'zander', perche: 'perch', 'truite-fario': 'brown-trout', carpe: 'carp' };

// Poissons d'ailleurs que l'Europe (choix éditorial du site : la liste montre d'abord les poissons qu'on pêche en Europe).
// Les introduits qu'on pêche en Europe (black-bass, perche soleil, truite arc-en-ciel, saumon de fontaine, amour blanc,
// carassin argenté…) restent avec l'Europe ; le cristivomer (lacs des Pyrénées) et le poisson-chat de canal aussi
// (décision d'Anthony du 06/12/2026, leurs fiches disent qu'ils ont été introduits en Europe).
const AILLEURS = new Set([
  'walleye', 'muskellunge', 'bluegill', 'crappie', 'smallmouth-bass',
  'murray-cod', 'golden-perch', 'barramundi', 'ayu', 'iwana', 'yamame-amago', 'peacock-bass', 'dorado',
  'pacu-tambaqui', 'snakehead'
]);
// Groupes de la liste, dans l'ordre ; les catégories sont celles de l'app (meta.js).
const GROUPES = ['predators', 'salmonids', 'whites', 'others', 'ailleurs'];
// Milieu de la scène (ciel et eau du site) d'une page espèce, selon sa catégorie.
const MILIEU = { predators: 'lac', salmonids: 'petite-riviere', whites: 'etang', others: 'grande-riviere', ailleurs: 'lac' };

const lireJson = chemin => JSON.parse(readFileSync(join(APP, chemin), 'utf8'));
const importer = async chemin => import(pathToFileURL(join(APP, chemin)).href);

// ─── Lecture de l'app ────────────────────────────────────────────────────────

const manifeste = lireJson('src/data/fiches-a-lire/manifeste.json');
const fiches = Object.fromEntries(LANGUES.map(l => [l, lireJson(`src/data/fiches-a-lire/langues/${l}.json`).fiches]));
const { SPECIES_META } = await importer('src/data/species/meta.js');
const { SPECIES_SCIENTIFIC_NAMES } = await importer('src/data/species/scientific-names.js');
const textesPoissons = (await importer('src/data/i18n-refonte/poissons.js')).default;
const rendu = readFileSync(join(APP, 'src/ui/species-sheet/sheet-render.js'), 'utf8');
const migr = /ESPECES_MIGRATRICES\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(rendu);
if (!migr) throw new Error('ESPECES_MIGRATRICES introuvable dans sheet-render.js');
const MIGRATEURS = new Set([...migr[1].matchAll(/'([^']+)'/g)].map(m => m[1]));

// ─── Outils ──────────────────────────────────────────────────────────────────

const kebab = texte => texte.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\([^)]*\)/g, ' ')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const nomSansParentheses = nom => nom.replace(/\s*[（(][^)）]*[)）]\s*/g, ' ').trim();

/** Le texte d'une saison, en suivant les renvois { comme } (même règle que texteDeSaison de l'app). */
function texteDeSaison(fiche, saison) {
  const vues = new Set();
  let courante = saison;
  while (fiche?.saisons?.[courante]?.comme && !vues.has(courante)) { vues.add(courante); courante = fiche.saisons[courante].comme; }
  const texte = fiche?.saisons?.[courante];
  return texte && !texte.comme ? { saison: courante, ...texte } : null;
}

/** Titres et meta descriptions : écrits à la main dans outils/fiches/seo.json (source, pas un fichier généré). */
const SEO_TEXTES = JSON.parse(readFileSync(join(SITE, 'outils/fiches/seo.json'), 'utf8'));
function seo(langue, cle) {
  const t = SEO_TEXTES[langue]?.[cle];
  if (!t?.title || !t?.description) throw new Error(`outils/fiches/seo.json : titre ou description manquant pour ${langue}/${cle}`);
  return t;
}

/** Largeur et hauteur d'un PNG (en-tête IHDR). */
function taillePng(chemin) {
  const b = readFileSync(chemin);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

function aOutil(nom) {
  try { execFileSync('/usr/bin/which', [nom], { stdio: 'ignore' }); return true; } catch { return false; }
}

/** Une source affichable : titre nettoyé (sans « | éditeur » final), éditeur, lien. */
function source(s) {
  let titre = String(s.titre ?? '').trim();
  // Une source de l'app (barbeau-meridional, PLOS ONE) a pour titre l'en-tête XML de l'article (licence, balises
  // <?cloudpmc…?>) et pour lien le XML brut d'Europe PMC : on garde le seul <article-title>, sans balise, et la page
  // de l'article. À corriger dans l'app (tools/fiches-especes/sources/) ; ce nettoyage ne touche alors plus rien.
  const titreArticle = titre.match(/<article-title[^>]*>([\s\S]*?)<\/article-title>/);
  if (titreArticle) titre = titreArticle[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const pmc = String(s.url ?? '').match(/^https:\/\/www\.ebi\.ac\.uk\/europepmc\/webservices\/rest\/(PMC\d+)\/fullTextXML$/);
  if (pmc) s = { ...s, url: `https://europepmc.org/article/PMC/${pmc[1]}` };
  const editeur = String(s.editeur ?? '').trim();
  if (editeur) titre = titre.replace(new RegExp(`\\s*[|–—-]\\s*${editeur.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'), '').trim();
  let hote = '';
  try { hote = new URL(s.url).hostname.replace(/^www\./, ''); } catch { /* lien illisible : gardé tel quel */ }
  if (titre) titre = titre.charAt(0).toUpperCase() + titre.slice(1);
  else titre = hote || s.url;
  return { titre, editeur: editeur || hote, url: s.url };
}

// ─── Construction des données ────────────────────────────────────────────────

// Illustrations en WebP si cwebp est là, sinon le PNG tel quel.
const EXTENSION = aOutil('cwebp') ? 'webp' : 'png';

const especes = [...manifeste.especes];
const commun = {};
const slugs = new Map();
const manques = [];

for (const id of especes) {
  const meta = SPECIES_META[id];
  if (!meta) { manques.push(`${id} : absent de meta.js (pas de nom affiché)`); continue; }
  const slug = FIXEES[id] ?? kebab(meta.label.en);
  if (slugs.has(slug)) throw new Error(`adresse anglaise en double : /species/${slug}/ (${slugs.get(slug)} et ${id})`);
  slugs.set(slug, id);

  const fichierSources = join(APP, 'tools/fiches-especes/sources', `${id}.json`);
  const vus = new Set();
  const sources = existsSync(fichierSources)
    ? JSON.parse(readFileSync(fichierSources, 'utf8')).sources.map(source).filter(s => s.url && !vus.has(s.url) && vus.add(s.url))
    : [];
  if (!sources.length) manques.push(`${id} : aucune source`);

  const png = join(APP, 'public/species', id, `${id}.png`);
  let image = null;
  if (existsSync(png)) {
    const empreinte = createHash('sha256').update(readFileSync(png)).digest('hex').slice(0, 8);
    image = { fichier: `${id}-${empreinte}`, source: png, ...taillePng(png) };
  } else manques.push(`${id} : pas d'illustration`);

  const groupe = AILLEURS.has(id) ? 'ailleurs' : meta.cat;
  commun[id] = {
    slug,
    latin: SPECIES_SCIENTIFIC_NAMES[id] ?? '',
    categorie: meta.cat,
    groupe,
    milieu: MILIEU[groupe] ?? 'lac',
    migration: MIGRATEURS.has(id),
    image: image ? { src: `/images/species/${image.fichier}.${EXTENSION}`, w: image.w, h: image.h } : null,
    sources,
    _image: image
  };
}

// Les textes, par langue : seulement les fiches qui existent nativement dans la langue.
const textes = {};
for (const langue of LANGUES) {
  textes[langue] = {};
  const presentes = new Set(manifeste.langues[langue] ?? []);
  for (const id of especes) {
    if (!commun[id]) continue;
    const fiche = fiches[langue][id];
    if (!presentes.has(id) || !fiche) { manques.push(`${id} : pas de fiche en ${langue}`); continue; }
    const poisson = Object.fromEntries(RUBRIQUES_POISSON.filter(k => fiche.poisson?.[k]?.length).map(k => [k, fiche.poisson[k]]));
    const saisons = SAISONS.map(saison => {
      const t = texteDeSaison(fiche, saison);
      if (!t) return { saison };
      const texte = Object.fromEntries(RUBRIQUES_SAISON.filter(k => t[k]?.length).map(k => [k, t[k]]));
      return { saison, ...(t.saison !== saison ? { comme: t.saison } : {}), ...texte };
    });
    textes[langue][id] = {
      nom: SPECIES_META[id].label[langue],
      enBref: fiche.enBref ?? [],
      poisson,
      saisons
    };
  }
}

// Titres des rubriques et des saisons, tels que l'app les affiche.
const CLES = ['ficheEnBref', 'ficheLePoisson', 'ficheAspect', 'ficheTaille', 'ficheHabitat', 'ficheNourriture', 'ficheOu',
  'ficheComment', 'ficheAttention', 'ficheTechniques', 'ficheSaisonFroid', 'ficheSaisonMontee', 'ficheSaisonFraie',
  'ficheSaisonReprise', 'ficheSaisonPleine', 'ficheSaisonChaud', 'ficheSaisonDescente', 'ficheMigration', 'ficheApresMigration'];
const titres = {};
for (const langue of LANGUES) {
  titres[langue] = {};
  for (const cle of CLES) {
    const v = textesPoissons[langue]?.[cle];
    if (!v) throw new Error(`titre ${cle} absent en ${langue} (src/data/i18n-refonte/poissons.js)`);
    titres[langue][cle] = v;
  }
}

// ─── Fichiers du site ────────────────────────────────────────────────────────

const ENTETE = 'Généré par outils/fiches/generer.mjs depuis les fiches de l’app : ne pas modifier à la main, relancer le script.';
const fichiers = new Map(); // chemin relatif au site → contenu (texte)
const json = valeur => `${JSON.stringify(valeur, null, 1)}\n`;
const yaml = valeur => JSON.stringify(valeur); // une chaîne JSON est une chaîne YAML valide

const communPublic = Object.fromEntries(Object.entries(commun).map(([id, c]) => {
  const { _image, ...reste } = c;
  return [id, reste];
}));
fichiers.set('data/especes/commun.json', json(communPublic));
fichiers.set('data/especes/titres.json', json(titres));
for (const langue of LANGUES) fichiers.set(`data/especes/${langue}.json`, json(textes[langue]));

const TITRES_LISTE = { en: 'Fish species', fr: 'Espèces' }; // titre court (menu, fil d'Ariane)
for (const langue of LANGUES) {
  const enTrop = Object.keys(SEO_TEXTES[langue] ?? {}).filter(cle => cle !== '_liste' && !textes[langue][cle]);
  if (enTrop.length) throw new Error(`outils/fiches/seo.json : espèces inconnues en ${langue} : ${enTrop.join(', ')}`);
}

for (const langue of LANGUES) {
  const dossier = langue === 'en' ? 'content/species' : 'content/fr/species';
  const t = seo(langue, '_liste');
  fichiers.set(`${dossier}/_index.md`, [
    '---', `# ${ENTETE}`, `title: ${yaml(TITRES_LISTE[langue])}`, `seoTitle: ${yaml(t.title)}`, `description: ${yaml(t.description)}`,
    `url: ${yaml(ADRESSES[langue].liste)}`, 'milieu: "etang"', '---', ''
  ].join('\n'));
  for (const [id, texte] of Object.entries(textes[langue])) {
    const c = commun[id];
    fichiers.set(`${dossier}/${id}.md`, [
      '---', `# ${ENTETE}`,
      `title: ${yaml(nomSansParentheses(texte.nom))}`,
      `seoTitle: ${yaml(seo(langue, id).title)}`,
      `description: ${yaml(seo(langue, id).description)}`,
      `url: ${yaml(ADRESSES[langue].page(c.slug, id))}`,
      `espece: ${yaml(id)}`,
      `groupe: ${yaml(c.groupe)}`,
      `milieu: ${yaml(c.milieu)}`,
      '---', ''
    ].join('\n'));
  }
}

// ─── Écriture (ou contrôle) ──────────────────────────────────────────────────

const GERES = ['content/species', 'content/fr/species', 'data/especes'];
function listerFichiers(dossier) {
  const abs = join(SITE, dossier);
  if (!existsSync(abs)) return [];
  return readdirSync(abs, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? listerFichiers(join(dossier, e.name)) : [join(dossier, e.name)]));
}

const images = Object.values(commun).filter(c => c._image).map(c => c._image);

if (CHECK) {
  const ecarts = [];
  for (const [chemin, contenu] of fichiers) {
    const abs = join(SITE, chemin);
    if (!existsSync(abs) || readFileSync(abs, 'utf8') !== contenu) ecarts.push(chemin);
  }
  for (const chemin of GERES.flatMap(listerFichiers)) if (!fichiers.has(chemin)) ecarts.push(`${chemin} (en trop)`);
  for (const i of images) if (!existsSync(join(SITE, 'static/images/species', `${i.fichier}.${EXTENSION}`))) ecarts.push(`illustration ${i.fichier}`);
  if (ecarts.length) { console.error(`Le site diffère des fiches de l’app :\n- ${ecarts.join('\n- ')}`); process.exit(1); }
  console.log('Pages espèces à jour.');
  process.exit(0);
}

for (const dossier of GERES) rmSync(join(SITE, dossier), { recursive: true, force: true });
for (const [chemin, contenu] of fichiers) {
  mkdirSync(dirname(join(SITE, chemin)), { recursive: true });
  writeFileSync(join(SITE, chemin), contenu);
}

// Illustrations : le nom porte l'empreinte du dessin (cache d'un an : un dessin changé change de nom). Une
// illustration déjà convertie est gardée ; celles qui ne servent plus sont effacées.
const dossierImages = join(SITE, 'static/images/species');
mkdirSync(dossierImages, { recursive: true });
const attendues = new Set(images.map(i => `${i.fichier}.${EXTENSION}`));
for (const nom of readdirSync(dossierImages)) if (!attendues.has(nom)) rmSync(join(dossierImages, nom), { force: true });
for (const i of images) {
  const sortie = join(dossierImages, `${i.fichier}.${EXTENSION}`);
  if (existsSync(sortie)) continue;
  if (EXTENSION === 'webp') execFileSync('cwebp', ['-quiet', '-q', '86', '-alpha_q', '100', '-m', '4', i.source, '-o', sortie]);
  else copyFileSync(i.source, sortie);
}

const nb = l => Object.keys(textes[l]).length;
console.log(`Pages espèces : ${nb('en')} en anglais, ${nb('fr')} en français ; ${images.length} illustrations (${EXTENSION}).`);
if (manques.length) console.log(`Manques :\n- ${manques.join('\n- ')}`);
