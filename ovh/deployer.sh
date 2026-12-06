#!/usr/bin/env bash
# Envoie public/ vers l'hébergement OVH avec lftp (mirror --reverse --delete).
# Appelé par .github/workflows/deploy-ovh.yml ; utilisable à la main pour un essai (avec un faux lftp, voir plus bas).
#
# Variables d'environnement (les secrets GitHub, jamais affichés) :
#   OVH_HOST       serveur FTP/SFTP de l'hébergement (ex. ftp.clusterNNN.hosting.ovh.net)
#   OVH_USER       identifiant FTP
#   OVH_PASSWORD   mot de passe FTP
#   OVH_DIR        dossier du site sur l'hébergement (ex. fishingmoments) ; JAMAIS vide, ".", "/" ni "www" seul
#   OVH_PROTOCOL   facultatif : sftp (défaut) ou ftps
#   OVH_PORT       facultatif : 22 pour sftp (défaut), 21 pour ftps
# Réglages :
#   SOURCE         dossier à envoyer (défaut : public)
#   SIMULATION     1 = « lftp --dry-run » : liste ce qui serait envoyé ou supprimé, sans rien changer
#   LFTP           commande lftp (défaut : lftp)
set -euo pipefail

echec() { echo "::error::$*" >&2; exit 1; }

: "${OVH_HOST:=}"; : "${OVH_USER:=}"; : "${OVH_PASSWORD:=}"; : "${OVH_DIR:=}"
: "${OVH_PROTOCOL:=}"; : "${OVH_PORT:=}"
SOURCE="${SOURCE:-public}"
SIMULATION="${SIMULATION:-0}"
LFTP="${LFTP:-lftp}"

# --- Secrets obligatoires (on dit lequel manque, jamais sa valeur).
for nom in OVH_HOST OVH_USER OVH_PASSWORD OVH_DIR; do
  [ -n "${!nom}" ] || echec "secret ou variable $nom vide ou absent(e). Voir docs/migration-ovh/BASCULE.md."
done

# --- Protocole et port.
protocole=$(printf '%s' "${OVH_PROTOCOL:-sftp}" | tr 'A-Z' 'a-z')
case "$protocole" in
  sftp) port="${OVH_PORT:-22}" ;;
  ftps) port="${OVH_PORT:-21}" ;;
  *) echec "OVH_PROTOCOL doit être sftp ou ftps (le FTP simple, non chiffré, est refusé)." ;;
esac
case "$port" in ''|*[!0-9]*) echec "OVH_PORT doit être un nombre." ;; esac
case "$OVH_HOST" in *[!A-Za-z0-9.-]*) echec "OVH_HOST contient des caractères inattendus (attendu : un nom de serveur, sans « sftp:// »)." ;; esac

# --- Garde-fou : le dossier cible. --delete supprime tout ce qui n'est pas dans public/ :
# il ne doit JAMAIS viser la racine de l'hébergement.
dossier=$(printf '%s' "$OVH_DIR" | tr -d '\r\n')
case "$dossier" in *[!A-Za-z0-9._/-]*) echec "OVH_DIR contient des caractères non autorisés (lettres, chiffres, . _ - / seulement)." ;; esac
case "/$dossier/" in *"/../"*) echec "OVH_DIR ne doit pas contenir « .. »." ;; esac
nu="$dossier"
while :; do
  case "$nu" in
    ./*) nu="${nu#./}" ;;
    /*)  nu="${nu#/}" ;;
    *)   break ;;
  esac
done
while :; do
  case "$nu" in
    */) nu="${nu%/}" ;;
    */.) nu="${nu%/.}" ;;
    *)   break ;;
  esac
done
case "$nu" in
  ""|"."|"www"|"www/."|"public_html"|"htdocs") echec "OVH_DIR refusé (« $dossier ») : c'est la racine de l'hébergement. Indiquer le dossier du site, par exemple le dossier créé dans Multisite." ;;
esac
dossier="${dossier%/}"

# --- Garde-fou : le dossier à envoyer doit ressembler à un site Hugo complet.
[ -d "$SOURCE" ] || echec "dossier $SOURCE introuvable : la construction Hugo a échoué ?"
for f in index.html 404.html .htaccess; do
  [ -f "$SOURCE/$f" ] || echec "$SOURCE/$f absent : l'envoi (qui supprime ce qui manque) est annulé."
done
nb=$(find "$SOURCE" -type f | wc -l | tr -d ' ')
[ "$nb" -ge 100 ] || echec "seulement $nb fichiers dans $SOURCE (au moins 100 attendus) : l'envoi est annulé pour ne rien vider."

# --- Script lftp : fichier privé, supprimé à la fin, mot de passe jamais en ligne de commande.
tmp=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ovh-deploy.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
chmod 700 "$tmp"
guillemets() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

{
  echo "set cmd:fail-exit yes"
  echo "set net:max-retries 3"
  echo "set net:timeout 30"
  echo "set net:reconnect-interval-base 5"
  if [ "$protocole" = sftp ]; then
    echo "set sftp:auto-confirm yes"
    echo "open -p $port sftp://$OVH_HOST"
  else
    echo "set ftp:ssl-force yes"
    echo "set ftp:ssl-protect-data yes"
    echo "set ssl:verify-certificate yes"
    echo "open -p $port ftp://$OVH_HOST"
  fi
  echo "user \"$(guillemets "$OVH_USER")\" \"$(guillemets "$OVH_PASSWORD")\""
  echo "mkdir -p -f \"$dossier\""
  option=""
  [ "$SIMULATION" = 1 ] && option="--dry-run"
  echo "mirror --reverse --delete --no-perms --parallel=4 --verbose=1 $option \"$SOURCE\" \"$dossier\""
  echo "bye"
} > "$tmp/envoi.lftp"
chmod 600 "$tmp/envoi.lftp"

echo "Envoi de $SOURCE/ ($nb fichiers) vers $protocole://$OVH_HOST:$port, dossier « $dossier »$([ "$SIMULATION" = 1 ] && echo ' (SIMULATION : rien n'"'"'est modifié)')"
"$LFTP" -f "$tmp/envoi.lftp"
echo "Envoi terminé."
