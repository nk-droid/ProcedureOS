#!/usr/bin/env bash
# Writes the settings and secrets of a one-host deployment, once. Run it on the server, as root, in
# the folder that holds compose.yaml. Existing secrets are kept, so it is safe to run again.
#
#   FORGE_APP_ID, FORGE_ALLOWED_ENVIRONMENT_IDS, POS_DATA_REGION   required
#   OLLAMA_MODEL, POS_AI_DAILY_CALL_CAP                            optional, for AI drafts
#   the Ollama key on standard input                               optional; never an argument
set -euo pipefail
umask 077
: "${FORGE_APP_ID:?}" "${FORGE_ALLOWED_ENVIRONMENT_IDS:?}" "${POS_DATA_REGION:?}"

# postgres:alpine runs as this user; it must own its key and read its passwords.
PG_UID=70
mkdir -p secrets/tls secrets/raw

secret() { # name, command that prints a new value
  local file="secrets/raw/$1"
  shift
  [[ -s "${file}" ]] || "$@" >"${file}"
  cat "${file}"
}

superuser="$(secret postgres openssl rand -hex 32)"
migrator="$(secret migrator openssl rand -hex 32)"
app="$(secret app openssl rand -hex 32)"
kernel="$(secret kernel openssl rand -hex 32)"
salt="$(secret telemetry-salt openssl rand -base64 32)"
cursor="$(secret cursor-key openssl rand -base64 32)"
release="$(secret release-key openssl rand -base64 32)"

if [[ ! -t 0 ]]; then
  ollama="$(cat)"
  [[ -z "${ollama}" ]] || printf '%s' "${ollama}" >secrets/raw/ollama
fi

# A private authority for the one database certificate: prod refuses anything below verify-full.
if [[ ! -s secrets/tls/server.crt ]]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 825 -subj '/CN=procedureos-host-ca' \
    -keyout secrets/raw/ca.key -out secrets/tls/ca.crt 2>/dev/null
  openssl req -newkey rsa:3072 -nodes -subj '/CN=postgres' \
    -keyout secrets/tls/server.key -out secrets/raw/server.csr 2>/dev/null
  openssl x509 -req -in secrets/raw/server.csr -CA secrets/tls/ca.crt -CAkey secrets/raw/ca.key \
    -CAcreateserial -days 825 -extfile <(printf 'subjectAltName=DNS:postgres') \
    -out secrets/tls/server.crt 2>/dev/null
fi

printf '%s' "${superuser}" >secrets/postgres-password
cat >secrets/role-passwords.sql <<SQL
ALTER ROLE pos_migrator PASSWORD '${migrator}';
ALTER ROLE pos_app PASSWORD '${app}';
ALTER ROLE pos_kernel PASSWORD '${kernel}';
SQL

common() {
  cat <<ENV
POS_ENV=prod
LOG_LEVEL=info
DB_SSL_MODE=verify-full
DB_CA_CERT_PATH=/run/pos-tls/ca.crt
TELEMETRY_PSEUDONYM_SALT=${salt}
ENV
}
runtime() {
  common
  cat <<ENV
DATABASE_URL_APP=postgres://pos_app:${app}@postgres:5432/procedureos
DATABASE_URL_KERNEL=postgres://pos_kernel:${kernel}@postgres:5432/procedureos
ENV
}

{
  common
  echo "DATABASE_URL_MIGRATOR=postgres://pos_migrator:${migrator}@postgres:5432/procedureos"
} >secrets/migrate.env
{
  runtime
  echo "FORGE_APP_ID=${FORGE_APP_ID}"
  echo "FORGE_ALLOWED_ENVIRONMENT_IDS=${FORGE_ALLOWED_ENVIRONMENT_IDS}"
  echo "POS_DATA_REGION=${POS_DATA_REGION}"
  echo "CURSOR_HMAC_KEYS=[{\"kid\":\"host-1\",\"key\":\"${cursor}\"}]"
  echo "ARTIFACT_HMAC_KEY={\"kid\":\"host-1\",\"key\":\"${release}\"}"
} >secrets/api.env
{
  runtime
  if [[ -s secrets/raw/ollama && -n "${OLLAMA_MODEL:-}" ]]; then
    echo "OLLAMA_API_KEY=$(cat secrets/raw/ollama)"
    echo "OLLAMA_MODEL=${OLLAMA_MODEL}"
    echo "POS_AI_DAILY_CALL_CAP=${POS_AI_DAILY_CALL_CAP:-10}"
  fi
} >secrets/worker.env

chown -R "${PG_UID}:${PG_UID}" secrets/tls secrets/postgres-password secrets/role-passwords.sql
# The app containers run as `node` and read only the public certificate.
chmod 755 secrets/tls
chmod 644 secrets/tls/ca.crt secrets/tls/server.crt
# Building an image here needs more memory than the running services leave on a 4 GB machine;
# without swap that build once stopped the whole server.
if [[ ! -f /swapfile ]]; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
  echo 'vm.swappiness=10' >/etc/sysctl.d/90-procedureos.conf
  swapon /swapfile
  sysctl -q -p /etc/sysctl.d/90-procedureos.conf
fi
echo "settings written"
