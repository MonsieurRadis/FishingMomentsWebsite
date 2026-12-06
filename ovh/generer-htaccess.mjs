#!/usr/bin/env node
// Génère static/.htaccess (Apache, hébergement mutualisé OVH) à partir de ovh/redirections.tsv.
//
//   node ovh/generer-htaccess.mjs              écrit static/.htaccess
//   node ovh/generer-htaccess.mjs --verifier   échoue (code 1) si static/.htaccess diffère de ce que le script écrit
//   node ovh/generer-htaccess.mjs --transition <fichier>
//       écrit dans <fichier> (jamais dans static/) une variante SANS les redirections du blog ni les replis :
//       HTTPS, www, 404 et caches seulement. Sert à servir l'ANCIEN site sur OVH avant la sortie de la 4.0
//       (voir docs/migration-ovh/BASCULE.md). Ne jamais la mettre dans static/.
//
// static/.htaccess ne s'édite JAMAIS à la main : on change le TSV ou ce script, puis on relance.
// Hugo copie static/.htaccess à la racine de public/ ; la GitHub Action le vérifie avant de construire.
// Aucune dépendance : Node 18 ou plus récent.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const transition = process.argv.includes('--transition');
const racine = join(dirname(fileURLToPath(import.meta.url)), '..');
const fichierTsv = join(racine, 'ovh', 'redirections.tsv');
const fichierSortie = join(racine, 'static', '.htaccess');

function echec(message) {
  console.error(`generer-htaccess : ${message}`);
  process.exit(1);
}

// --- Domaine du site : lu dans hugo.toml (baseURL), pas recopié ici.
const hugoToml = readFileSync(join(racine, 'hugo.toml'), 'utf8');
const base = /^baseURL\s*=\s*['"]https:\/\/([a-z0-9.-]+)\/?['"]/m.exec(hugoToml);
if (!base) echec('baseURL en https introuvable dans hugo.toml');
const domaine = base[1];
const origine = `https://${domaine}`;
const domaineRegex = domaine.replace(/\./g, '\\.');

// --- Lecture et contrôle du TSV.
if (!existsSync(fichierTsv)) echec(`${fichierTsv} introuvable`);
const lignes = readFileSync(fichierTsv, 'utf8').split('\n').filter((l) => l.trim() !== '');
const entete = lignes.shift().split('\t');
if (entete.join('|') !== 'ancienne|nouvelle|type') echec('en-tête attendu : ancienne<TAB>nouvelle<TAB>type');

const caracteresSurs = /^\/[A-Za-z0-9._~%\/-]*\/$/;
const vues = new Set();
const redirections = lignes.map((ligne, i) => {
  const [ancienne, nouvelle, type, ...reste] = ligne.split('\t');
  const ou = `ligne ${i + 2} du TSV`;
  if (reste.length || !type) echec(`${ou} : trois colonnes attendues`);
  if (!caracteresSurs.test(ancienne)) echec(`${ou} : ancienne adresse invalide (« ${ancienne} », il faut /…/)`);
  if (!caracteresSurs.test(nouvelle)) echec(`${ou} : nouvelle adresse invalide (« ${nouvelle} », il faut /…/)`);
  if (ancienne === nouvelle) echec(`${ou} : redirection vers elle-même (boucle)`);
  if (vues.has(ancienne)) echec(`${ou} : ancienne adresse en double (${ancienne})`);
  vues.add(ancienne);
  // Une destination ne doit pas retomber dans un repli (sinon double saut ou boucle).
  if (/^\/(fr\/)?(blog|tags|categories)(\/|$)/.test(nouvelle)) echec(`${ou} : la destination ${nouvelle} est couverte par un repli`);
  return { ancienne, nouvelle, type };
});
if (redirections.length === 0) echec('le TSV ne contient aucune redirection');
// Une destination qui est elle-même une ancienne adresse = redirection en chaîne.
for (const r of redirections) {
  if (vues.has(r.nouvelle)) echec(`${r.ancienne} -> ${r.nouvelle} : la destination est elle-même redirigée (chaîne)`);
}

const motif = (chemin) => '^' + chemin.slice(1).replace(/[.]/g, '\\.').replace(/\/$/, '') + '/?$';

// --- Écriture.
const sortie = [];
const a = (...l) => sortie.push(...l);

a(
  '# ============================================================================',
  '# FICHIER GÉNÉRÉ. Ne pas éditer à la main.',
  '# Source : ovh/redirections.tsv et ovh/generer-htaccess.mjs',
  '# Régénérer : node ovh/generer-htaccess.mjs   (contrôle : --verifier)',
  `# Serveur visé : Apache 2.4, hébergement web mutualisé OVH. Domaine : ${domaine}`,
  '# Un seul module de réécriture (mod_rewrite) : pas de mod_alias, donc pas de',
  '# conflit d\'ordre entre Redirect et RewriteRule.',
  '# ============================================================================',
  '',
  '# --- Types de fichiers que certains Apache ne connaissent pas',
  '<IfModule mod_mime.c>',
  '  AddType font/woff2 .woff2',
  '  AddType image/webp .webp',
  '  AddType image/avif .avif',
  '</IfModule>',
  '',
  '# --- Compression des textes',
  '<IfModule mod_deflate.c>',
  '  AddOutputFilterByType DEFLATE text/html text/plain text/css text/xml application/xml application/rss+xml text/javascript application/javascript application/json image/svg+xml',
  '</IfModule>',
  '',
  '# --- Page « introuvable » de Hugo (anglais par défaut, français sous /fr/)',
  'ErrorDocument 404 /404.html',
  '<IfModule mod_version.c>',
  '  <IfVersion >= 2.4>',
  '    <If "%{REQUEST_URI} =~ m#^/fr(/|$)#">',
  '      ErrorDocument 404 /fr/404.html',
  '    </If>',
  '  </IfVersion>',
  '</IfModule>',
  '',
  '<IfModule mod_rewrite.c>',
  'RewriteEngine On',
  '',
  '# --- 1. HTTPS et domaine nu, en un seul saut',
  '# OVH n\'a pas de bouton « forcer HTTPS » pour un site sur mesure : la règle est ici.',
  '# %{HTTPS} vaut « on » sur le mutualisé ; %{ENV:HTTPS} couvre la variante Cloud Web.',
  '# Pas de redirection : en local (localhost, 127.0.0.1) et pour la validation Let\'s Encrypt.',
  'RewriteCond %{REQUEST_URI} !^/\\.well-known/acme-challenge/',
  'RewriteCond %{HTTP_HOST} !^(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]+)?$ [NC]',
  'RewriteCond %{HTTPS} !=on',
  'RewriteCond %{ENV:HTTPS} !=on',
  `RewriteRule ^ ${origine}%{REQUEST_URI} [R=301,L]`,
  '',
  '# --- 2. www vers le domaine nu (déjà en HTTPS à ce stade)',
  'RewriteCond %{REQUEST_URI} !^/\\.well-known/acme-challenge/',
  `RewriteCond %{HTTP_HOST} ^www\\.${domaineRegex}(:[0-9]+)?$ [NC]`,
  `RewriteRule ^ ${origine}%{REQUEST_URI} [R=301,L]`,
  '',
);

if (!transition) {
a(`# --- 3. Anciennes adresses du blog : ${redirections.length} redirections 301 exactes (avec ou sans « / » final)`);

const parType = new Map();
for (const r of redirections) {
  if (!parType.has(r.type)) parType.set(r.type, []);
  parType.get(r.type).push(r);
}
for (const [type, liste] of parType) {
  a('', `# type : ${type} (${liste.length})`);
  for (const r of liste) a(`RewriteRule ${motif(r.ancienne)} ${origine}${r.nouvelle} [R=301,L]`);
}

a(
  '',
  '# --- 4. Replis : tout le reste de l\'ancien blog, des mots-clés et des catégories',
  `RewriteRule ^blog(/|$) ${origine}/species/ [R=301,L]`,
  `RewriteRule ^fr/blog(/|$) ${origine}/fr/especes/ [R=301,L]`,
  `RewriteRule ^(tags|categories)(/|$) ${origine}/species/ [R=301,L]`,
  `RewriteRule ^fr/(tags|categories)(/|$) ${origine}/fr/especes/ [R=301,L]`,
  '',
);
}

a(
  '# --- 5. Marqueurs de cache (lus plus bas par mod_headers ; « - » = pas de réécriture)',
  'RewriteRule ^images/ - [E=FM_CACHE_IMMUTABLE:1]',
  'RewriteRule ^(css|js)/.+\\.[0-9a-f]{64}\\.(css|js)$ - [E=FM_CACHE_IMMUTABLE:1]',
  'RewriteRule ^fonts/ - [E=FM_CACHE_FONT:1]',
  '</IfModule>',
  '',
  '# --- 6. En-têtes de cache',
  '# Images (/images/) et CSS/JS à empreinte : un an, immuable (une image remplacée doit changer de nom).',
  '# Polices : 30 jours. Tout le reste (HTML, XML) : jamais figé, revalidé à chaque visite.',
  '<IfModule mod_headers.c>',
  '  Header set Cache-Control "public, max-age=31536000, immutable" env=FM_CACHE_IMMUTABLE',
  '  Header set Cache-Control "public, max-age=2592000" env=FM_CACHE_FONT',
  '  Header setifempty Cache-Control "public, max-age=0, must-revalidate"',
  '</IfModule>',
  '',
);

if (transition) {
  sortie.splice(1, 0, '# VARIANTE DE TRANSITION : sans les redirections du blog (pour l\'ancien site). Ne pas mettre dans static/.');
}
const contenu = sortie.join('\n');

if (transition) {
  const cible = process.argv[process.argv.indexOf('--transition') + 1];
  if (!cible || cible.startsWith('--')) echec('--transition demande un fichier de sortie');
  if (resolve(cible) === resolve(fichierSortie)) echec('la variante de transition ne s\'écrit jamais dans static/.htaccess');
  writeFileSync(cible, contenu);
  console.log(`generer-htaccess : variante de transition écrite dans ${cible}.`);
} else if (process.argv.includes('--verifier')) {
  const actuel = existsSync(fichierSortie) ? readFileSync(fichierSortie, 'utf8') : null;
  if (actuel !== contenu) {
    echec('static/.htaccess diffère de ce que le script écrit. Relancer : node ovh/generer-htaccess.mjs');
  }
  console.log(`generer-htaccess : static/.htaccess conforme (${redirections.length} redirections).`);
} else {
  writeFileSync(fichierSortie, contenu);
  console.log(`generer-htaccess : static/.htaccess écrit (${redirections.length} redirections).`);
}
