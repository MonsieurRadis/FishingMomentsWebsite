#!/usr/bin/env bash
# Banc de test de static/.htaccess avec l'Apache du Mac (/usr/sbin/httpd, 2.4).
# Sans sudo, sans toucher à la configuration du système : une config à part, un port libre
# au-dessus de 8000 (en écoute sur 127.0.0.1 seulement), AllowOverride All, et Apache est
# arrêté à la fin, même en cas d'échec.
#
#   bash ovh/tester-htaccess.sh [--suivre] [--verbeux] <racine>
#
#   <racine>   dossier du site à servir : public/ (construit par Hugo) ou une racine de test
#              fabriquée par ovh/racine-de-test.sh. Il doit contenir le .htaccess généré.
#   --suivre   vérifie en plus que CHAQUE destination du TSV répond 200 (il faut les vraies pages).
#   --verbeux  affiche aussi les contrôles réussis.
#
# Variable facultative : FM_BANC_DIR = dossier de travail ; config et journaux vont dans son sous-dossier banc-httpd/
# (le seul que le banc vide). Défaut : $TMPDIR/fm-htaccess.
#
# Pour que « Location exacte » reste vérifiable en local, le banc sert une COPIE du .htaccess où
# seul le domaine de production (https://fishingmoments.eu) est remplacé par l'adresse locale.
# La racine donnée n'est jamais modifiée (le banc la sert par des liens symboliques).
# Le contrôle « HTTPS » est simulé : un second port dont les requêtes se déclarent en HTTPS.
set -uo pipefail

SUIVRE=0; VERBEUX=0; RACINE=""
for arg in "$@"; do
  case "$arg" in
    --suivre) SUIVRE=1 ;;
    --verbeux) VERBEUX=1 ;;
    -*) echo "option inconnue : $arg" >&2; exit 2 ;;
    *) RACINE="$arg" ;;
  esac
done
[ -n "$RACINE" ] && [ -d "$RACINE" ] || { echo "usage : tester-htaccess.sh [--suivre] [--verbeux] <racine>" >&2; exit 2; }
RACINE=$(cd "$RACINE" && pwd -P)

DEPOT=$(cd "$(dirname "$0")/.." && pwd -P)
TSV="$DEPOT/ovh/redirections.tsv"
HTTPD=/usr/sbin/httpd
BANC="${FM_BANC_DIR:-${TMPDIR:-/tmp}/fm-htaccess}/banc-httpd"   # seul ce sous-dossier est vidé

[ -x "$HTTPD" ] || { echo "Apache introuvable : $HTTPD" >&2; exit 2; }
[ -f "$RACINE/.htaccess" ] || { echo "pas de .htaccess dans $RACINE" >&2; exit 2; }

# --- 0. Le .htaccess du dépôt est bien celui que le script écrit, et c'est celui de la racine.
node "$DEPOT/ovh/generer-htaccess.mjs" --verifier || exit 1
cmp -s "$DEPOT/static/.htaccess" "$RACINE/.htaccess" || { echo "le .htaccess de la racine diffère de static/.htaccess" >&2; exit 1; }

# --- Port libre au-dessus de 8000 (et le suivant, pour le HTTPS simulé).
port_libre() { ! lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
PORT=""
for _ in $(seq 1 60); do
  c=$((8100 + RANDOM % 800))
  if port_libre "$c" && port_libre $((c + 1)); then PORT=$c; break; fi
done
[ -n "$PORT" ] || { echo "aucun port libre trouvé" >&2; exit 2; }
PORT_HTTPS=$((PORT + 1))

# --- Fabrication de la config et de la racine servie.
rm -rf "$BANC"; mkdir -p "$BANC/run" "$BANC/site" || exit 2
chmod 700 "$BANC"
ORIGINE_PROD=$(sed -n 's|^RewriteRule \^ \(https://[^%]*\)%{REQUEST_URI}.*|\1|p' "$RACINE/.htaccess" | head -1)
[ -n "$ORIGINE_PROD" ] || { echo "origine introuvable dans le .htaccess" >&2; exit 1; }
HOTE_PROD=${ORIGINE_PROD#https://}
ORIGINE="http://localhost:$PORT"

for f in "$RACINE"/* "$RACINE"/.[!.]*; do
  [ -e "$f" ] || continue
  [ "$(basename "$f")" = ".htaccess" ] && continue
  ln -s "$f" "$BANC/site/$(basename "$f")"
done
sed "s|$ORIGINE_PROD|$ORIGINE|g" "$RACINE/.htaccess" > "$BANC/site/.htaccess"

MODS="mpm_prefork authz_core authz_host unixd log_config mime dir env setenvif filter headers deflate version rewrite"
{
  echo "ServerRoot \"/usr\""
  echo "DefaultRuntimeDir \"$BANC/run\""
  echo "PidFile \"$BANC/run/httpd.pid\""
  echo "ServerName localhost"
  echo "Listen 127.0.0.1:$PORT"
  echo "Listen 127.0.0.1:$PORT_HTTPS"
  for m in $MODS; do echo "LoadModule ${m}_module libexec/apache2/mod_$m.so"; done
  echo "ErrorLog \"$BANC/error.log\""
  echo "LogLevel warn"
  echo "LogFormat \"%h %>s %r\" simple"
  echo "CustomLog \"$BANC/acces.log\" simple"
  echo "TypesConfig /private/etc/apache2/mime.types"
  echo "DocumentRoot \"$BANC/site\""
  echo "<Directory />"
  echo "  AllowOverride None"
  echo "  Require all denied"
  echo "</Directory>"
  echo "<Directory \"$BANC/site\">"
  echo "  Options FollowSymLinks"
  echo "  AllowOverride All"
  echo "  Require all granted"
  echo "</Directory>"
  echo "<Directory \"$RACINE\">"
  echo "  Options FollowSymLinks"
  echo "  AllowOverride None"
  echo "  Require all granted"
  echo "</Directory>"
  echo "<Files \".ht*\">"
  echo "  Require all denied"
  echo "</Files>"
  echo "<VirtualHost 127.0.0.1:$PORT>"
  echo "</VirtualHost>"
  echo "<VirtualHost 127.0.0.1:$PORT_HTTPS>"
  echo "  SetEnvIf Remote_Addr .* HTTPS=on"
  echo "</VirtualHost>"
} > "$BANC/httpd.conf"

"$HTTPD" -f "$BANC/httpd.conf" -t >"$BANC/syntaxe.txt" 2>&1 || { echo "config Apache invalide :"; cat "$BANC/syntaxe.txt"; exit 1; }

# --- Démarrage, et arrêt garanti.
HTTPD_PID=""
arreter() {
  if [ -n "$HTTPD_PID" ] && kill -0 "$HTTPD_PID" 2>/dev/null; then
    kill -TERM "$HTTPD_PID" 2>/dev/null
    for _ in $(seq 1 30); do kill -0 "$HTTPD_PID" 2>/dev/null || break; sleep 0.1; done
    kill -KILL "$HTTPD_PID" 2>/dev/null
  fi
  HTTPD_PID=""
}
trap arreter EXIT INT TERM HUP

# set -m : Apache tourne dans son propre groupe de processus (à l'arrêt il signale tout son groupe).
set -m
"$HTTPD" -f "$BANC/httpd.conf" -D FOREGROUND >"$BANC/demarrage.txt" 2>&1 &
HTTPD_PID=$!
set +m
pret=0
for _ in $(seq 1 50); do
  curl -s -o /dev/null --max-time 1 "$ORIGINE/" && { pret=1; break; }
  kill -0 "$HTTPD_PID" 2>/dev/null || break
  sleep 0.1
done
if [ "$pret" != 1 ]; then
  echo "Apache ne démarre pas :"; tail -n 15 "$BANC/demarrage.txt" "$BANC/error.log" 2>/dev/null
  exit 1
fi

# --- Petits outils de contrôle.
NB_OK=0; NB_ECHEC=0
ok()   { NB_OK=$((NB_OK + 1)); [ "$VERBEUX" = 1 ] && echo "  ok    $1"; return 0; }
echec() { NB_ECHEC=$((NB_ECHEC + 1)); echo "  ECHEC $1"; return 0; }

# entetes <url> [curl options...] : affiche les en-têtes de la réponse finale (sans suivre).
entetes() { local u=$1; shift; curl -s -o /dev/null -D - --max-time 10 "$@" "$u" | tr -d '\r'; }
statut()   { echo "$1" | sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p'; }
valeur()   { echo "$1" | awk -v k="$(echo "$2" | tr 'A-Z' 'a-z')" -F': ' 'tolower($1)==k {sub(/^[^:]*: /,""); print; exit}'; }

# attendre_redirection <libellé> <url> <Location attendue> [curl options...]
attendre_redirection() {
  local lib=$1 url=$2 loc=$3; shift 3
  local h s l
  h=$(entetes "$url" "$@"); s=$(statut "$h"); l=$(valeur "$h" location)
  if [ "$s" = 301 ] && [ "$l" = "$loc" ]; then ok "$lib"; else echec "$lib : reçu $s, Location « $l », attendu 301 « $loc »"; fi
}
attendre_statut() { # <libellé> <url> <code> [curl options...]
  local lib=$1 url=$2 code=$3; shift 3
  local s; s=$(statut "$(entetes "$url" "$@")")
  if [ "$s" = "$code" ]; then ok "$lib"; else echec "$lib : reçu $s, attendu $code"; fi
}
attendre_entete() { # <libellé> <url> <nom> <valeur exacte attendue> [curl options...]
  local lib=$1 url=$2 nom=$3 attendu=$4; shift 4
  local v; v=$(valeur "$(entetes "$url" "$@")" "$nom")
  if [ "$v" = "$attendu" ]; then ok "$lib"; else echec "$lib : $nom = « $v », attendu « $attendu »"; fi
}

echo "banc : Apache $("$HTTPD" -v | sed -n 's/.*Apache\/\([0-9.]*\).*/\1/p') sur $ORIGINE, racine $RACINE"

# --- 1. Les redirections du TSV : 301 et Location exacte (avec et sans « / » final).
echo "1. redirections du TSV"
n=0
while IFS=$'\t' read -r ancienne nouvelle type; do
  [ -z "$ancienne" ] && continue
  n=$((n + 1))
  attendre_redirection "$ancienne" "$ORIGINE$ancienne" "$ORIGINE$nouvelle"
  attendre_redirection "${ancienne%/} (sans « / » final)" "$ORIGINE${ancienne%/}" "$ORIGINE$nouvelle"
done < <(tail -n +2 "$TSV")
echo "   $n lignes du TSV contrôlées (deux formes chacune)"

# --- 2. Les replis.
echo "2. replis"
attendre_redirection "/blog/inconnu/ -> /species/" "$ORIGINE/blog/inconnu/" "$ORIGINE/species/"
attendre_redirection "/blog/a/b/c.html -> /species/" "$ORIGINE/blog/a/b/c.html" "$ORIGINE/species/"
attendre_redirection "/blog/index.xml -> /species/" "$ORIGINE/blog/index.xml" "$ORIGINE/species/"
attendre_redirection "/fr/blog/inconnu/ -> /fr/especes/" "$ORIGINE/fr/blog/inconnu/" "$ORIGINE/fr/especes/"
attendre_redirection "/tags/carpe/ -> /species/" "$ORIGINE/tags/carpe/" "$ORIGINE/species/"
attendre_redirection "/tags/ -> /species/" "$ORIGINE/tags/" "$ORIGINE/species/"
attendre_redirection "/categories/gear-and-equipment/ -> /species/" "$ORIGINE/categories/gear-and-equipment/" "$ORIGINE/species/"
attendre_redirection "/fr/tags/carpe/ -> /fr/especes/" "$ORIGINE/fr/tags/carpe/" "$ORIGINE/fr/especes/"
attendre_redirection "/fr/categories/x/ -> /fr/especes/" "$ORIGINE/fr/categories/x/" "$ORIGINE/fr/especes/"
attendre_redirection "chaîne de requête conservée" "$ORIGINE/blog/inconnu/?utm_source=a&b=c" "$ORIGINE/species/?utm_source=a&b=c"
attendre_redirection "chaîne de requête conservée (TSV)" "$ORIGINE/blog/?x=1" "$ORIGINE/species/?x=1"

# --- 3. HTTPS et www (le Host de production est simulé avec -H ; port 2 = requêtes déjà en HTTPS).
echo "3. HTTPS et www"
attendre_redirection "http, domaine nu -> https" "$ORIGINE/app/?m=nuit" "$ORIGINE/app/?m=nuit" -H "Host: $HOTE_PROD"
attendre_redirection "http, www -> domaine nu, un seul saut" "$ORIGINE/app/" "$ORIGINE/app/" -H "Host: www.$HOTE_PROD"
attendre_redirection "http, www, ancienne adresse -> domaine nu (puis le TSV)" "$ORIGINE/blog/inconnu/?a=b" "$ORIGINE/blog/inconnu/?a=b" -H "Host: www.$HOTE_PROD"
attendre_redirection "https, www -> domaine nu" "http://localhost:$PORT_HTTPS/support/" "$ORIGINE/support/" -H "Host: www.$HOTE_PROD"
attendre_statut "https, domaine nu : pas de redirection" "http://localhost:$PORT_HTTPS/support/" 200 -H "Host: $HOTE_PROD"
attendre_statut "https, domaine nu : / répond 200" "http://localhost:$PORT_HTTPS/" 200 -H "Host: $HOTE_PROD"
attendre_redirection "https, domaine nu : ancienne adresse -> TSV" "http://localhost:$PORT_HTTPS/blog/species-guides/" "$ORIGINE/species/" -H "Host: $HOTE_PROD"
# Un fichier de validation absent donne 404 ; sa page d'erreur peut ensuite être redirigée, mais jamais l'adresse du défi elle-même.
h=$(entetes "$ORIGINE/.well-known/acme-challenge/essai" -H "Host: $HOTE_PROD")
case "$(valeur "$h" location)" in *acme-challenge*) echec "validation Let's Encrypt : le défi est redirigé";; *) ok "validation Let's Encrypt : le défi n'est pas redirigé";; esac
attendre_statut "localhost : pas de passage forcé en HTTPS" "$ORIGINE/privacy/" 200

# --- 4. Pages qui doivent répondre 200.
echo "4. pages vivantes"
for p in / /app/ /support/ /privacy/ /terms/ /fr/ /fr/app/ /fr/support/ /fr/privacy/ /fr/terms/; do
  attendre_statut "$p" "$ORIGINE$p" 200
done

# --- 5. Page 404 de Hugo.
echo "5. page introuvable"
comparer_404() { # <libellé> <url> <fichier attendu>
  local lib=$1 url=$2 fichier=$3 s
  s=$(curl -s -o "$BANC/corps.html" -w '%{http_code}' --max-time 10 "$url")
  if [ "$s" != 404 ]; then echec "$lib : code $s, attendu 404"
  elif cmp -s "$BANC/corps.html" "$fichier"; then ok "$lib"
  else echec "$lib : le corps n'est pas celui de $(basename "$(dirname "$fichier")")/$(basename "$fichier")"; fi
}
[ -f "$RACINE/404.html" ] && comparer_404 "adresse inconnue (EN)" "$ORIGINE/cette-page-n-existe-pas/" "$RACINE/404.html" || echec "404.html absent de la racine"
if [ -f "$RACINE/fr/404.html" ]; then
  comparer_404 "adresse inconnue sous /fr/ (page 404 française)" "$ORIGINE/fr/cette-page-n-existe-pas/" "$RACINE/fr/404.html"
else
  comparer_404 "adresse inconnue sous /fr/ (pas de fr/404.html : page EN)" "$ORIGINE/fr/cette-page-n-existe-pas/" "$RACINE/404.html"
fi
attendre_statut "fichier .htaccess non servi" "$ORIGINE/.htaccess" 403

# --- 6. En-têtes de cache et compression.
echo "6. en-têtes de cache"
premier() { (cd "$RACINE" && find "$1" -type f -name "$2" 2>/dev/null | sort | head -1); }
IMG=$(premier images '*.webp'); [ -n "$IMG" ] || IMG=$(premier images '*.jpg')
CSS=$(premier css 'site.min.*.css'); JS=$(premier js 'site.min.*.js'); POL=$(premier fonts '*.woff2')
if [ -n "$IMG" ]; then attendre_entete "image /$IMG : un an, immuable" "$ORIGINE/$IMG" cache-control "public, max-age=31536000, immutable"
else echec "aucune image trouvée dans la racine"; fi
[ -n "$CSS" ] && attendre_entete "CSS à empreinte : un an, immuable" "$ORIGINE/$CSS" cache-control "public, max-age=31536000, immutable"
[ -n "$JS" ] && attendre_entete "JS à empreinte : un an, immuable" "$ORIGINE/$JS" cache-control "public, max-age=31536000, immutable"
[ -n "$POL" ] && attendre_entete "police : 30 jours" "$ORIGINE/$POL" cache-control "public, max-age=2592000"
[ -n "$POL" ] && attendre_entete "police : type MIME font/woff2" "$ORIGINE/$POL" content-type "font/woff2"
attendre_entete "page HTML non figée" "$ORIGINE/app/" cache-control "public, max-age=0, must-revalidate"
g=$(valeur "$(entetes "$ORIGINE/" -H 'Accept-Encoding: gzip')" content-encoding)
if [ "$g" = gzip ]; then ok "compression gzip du HTML"; else echec "compression gzip du HTML : Content-Encoding = « $g »"; fi

# --- 7. Chaque destination répond 200 (option --suivre).
if [ "$SUIVRE" = 1 ]; then
  echo "7. destinations des redirections (--suivre)"
  nd=0
  while IFS= read -r d; do
    nd=$((nd + 1)); attendre_statut "destination $d" "$ORIGINE$d" 200
  done < <(tail -n +2 "$TSV" | cut -f2 | sort -u)
  echo "   $nd destinations distinctes contrôlées"
fi

arreter
echo
if [ "$NB_ECHEC" = 0 ]; then
  echo "BANC REUSSI : $NB_OK contrôles ok, 0 échec."
  exit 0
else
  echo "BANC EN ECHEC : $NB_OK ok, $NB_ECHEC échec(s)."
  echo "journaux : $BANC/error.log, $BANC/acces.log"
  exit 1
fi
