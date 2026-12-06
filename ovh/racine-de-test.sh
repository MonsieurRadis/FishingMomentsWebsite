#!/usr/bin/env bash
# Fabrique une racine de site MINIMALE pour le banc de test (ovh/tester-htaccess.sh),
# sans passer par Hugo : toutes les destinations du TSV, les pages fixes, les pages 404,
# quelques fichiers pour les en-têtes de cache, et static/.htaccess tel quel.
#
#   bash ovh/racine-de-test.sh <dossier à créer ou à vider>
set -euo pipefail

cd "$(dirname "$0")/.."
cible="${1:?usage : racine-de-test.sh <dossier>}"
case "$cible" in ""|"/"|"$HOME"|"$PWD") echo "dossier refusé : $cible" >&2; exit 2;; esac

rm -rf "$cible"
mkdir -p "$cible"

page() { # page <chemin-url-avec-/-final> <titre>
  mkdir -p "$cible$1"
  printf '<!doctype html><html><head><meta charset="utf-8"><title>%s</title></head><body><h1>%s</h1></body></html>\n' "$2" "$2" > "$cible$1index.html"
}

# Destinations du TSV
tail -n +2 ovh/redirections.tsv | cut -f2 | sort -u | while IFS= read -r d; do page "$d" "test $d"; done

# Pages fixes (anglais et français)
for p in / /app/ /support/ /privacy/ /terms/ /legal-notice/ /fr/ /fr/app/ /fr/support/ /fr/privacy/ /fr/terms/ /fr/mentions-legales/ /species/ /fr/especes/; do page "$p" "test $p"; done

printf '<!doctype html><html lang="en"><body><h1>PAGE INTROUVABLE (test EN)</h1></body></html>\n' > "$cible/404.html"
printf '<!doctype html><html lang="fr"><body><h1>PAGE INTROUVABLE (test FR)</h1></body></html>\n' > "$cible/fr/404.html"

mkdir -p "$cible/images/app" "$cible/css" "$cible/js" "$cible/fonts"
printf 'RIFFtestWEBP' > "$cible/images/app/test.webp"
printf 'jpegtest' > "$cible/images/og-image.jpg"
empreinte=$(printf 'a%.0s' $(seq 1 64))
printf 'body{margin:0}\n' > "$cible/css/site.min.$empreinte.css"
printf 'void 0;\n' > "$cible/js/site.min.$empreinte.js"
printf 'woff2test' > "$cible/fonts/test.woff2"
printf '<?xml version="1.0"?><urlset/>\n' > "$cible/sitemap.xml"

cp static/.htaccess "$cible/.htaccess"
echo "racine de test prête : $cible ($(find "$cible" -type f | wc -l | tr -d ' ') fichiers)"
