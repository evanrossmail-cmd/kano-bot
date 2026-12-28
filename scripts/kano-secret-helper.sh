#!/bin/sh
# Hermes "command helper" secret source for Kanto Bot.
#
# Hermes runs this once per profile when it loads that profile's credentials.
# It prints KEY=VALUE lines for the environment variables listed in the
# profile's kano-secrets.list, reading each value from:
#   1. Kanto's headless-safe encrypted store (~/.kanobot/data/secrets.enc)
#   2. Falling back to the macOS login Keychain (service "kanobot")
# Nothing is written to disk and nothing is printed to stderr.
#
# Usage: kano-secret-helper.sh <profile>
profile="$1"
[ -n "$profile" ] || exit 0
kano_home="${KANO_HOME:-$HOME/.kanobot}"
home="${HERMES_HOME:-$kano_home/hermes}"
case "$home" in */profiles/*) list="$home/kano-secrets.list" ;; *) list="$home/profiles/$profile/kano-secrets.list" ;; esac
[ -r "$list" ] || exit 0
service="${KANO_KEYCHAIN_SERVICE:-kanobot}"

# Test mode: plain tab-separated file inside throwaway test home.
if [ -n "${KANO_TEST_SECRETS_FILE:-}" ]; then
  lookup_test() {
    awk -F '\t' -v a="$1" '$1 == a { print substr($0, length($1) + 2); found = 1; exit } END { exit found ? 0 : 1 }' "$KANO_TEST_SECRETS_FILE" 2>/dev/null
  }
  while IFS= read -r name; do
    case "$name" in ''|*[!A-Za-z0-9_]*) continue ;; esac
    value="$(lookup_test "env/$profile/$name")" || value="$(lookup_test "env/shared/$name")" || continue
    [ -n "$value" ] && printf '%s=%s\n' "$name" "$value"
  done < "$list"
  exit 0
fi

# Resolve node for decrypting ~/.kanobot/data/secrets.enc in one fast pass.
NODE_BIN="${KANO_NODE:-}"
if [ -z "$NODE_BIN" ] && [ -r "$kano_home/kano.env" ]; then
  NODE_BIN="$(sed -n 's/^KANO_NODE=\(.*\)$/\1/p' "$kano_home/kano.env" | tail -1)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  PATH="/opt/homebrew/bin:/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/node/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$HOME/.local/share/mise/shims:$HOME/.asdf/shims:/usr/bin:/bin:$PATH"
  NODE_BIN="$(command -v node 2>/dev/null || true)"
fi
if [ -z "$NODE_BIN" ] && [ -d "$HOME/.nvm/versions/node" ]; then
  for cand in "$HOME/.nvm/versions/node"/v*/bin/node; do
    [ -x "$cand" ] && NODE_BIN="$cand"
  done
fi

enc_file="$kano_home/data/secrets.enc"
key_file="$kano_home/data/.secrets.key"

if [ -n "$NODE_BIN" ] && [ -r "$enc_file" ] && [ -r "$key_file" ]; then
  "$NODE_BIN" -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");
    const { execFileSync } = require("node:child_process");
    const [profile, listFile, encFile, keyFile, service] = process.argv.slice(1);
    let secrets = {};
    try {
      const key = Buffer.from(fs.readFileSync(keyFile, "utf8").trim(), "hex");
      const env = JSON.parse(fs.readFileSync(encFile, "utf8"));
      if (env && env.v === 1 && key.length === 32) {
        const dec = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
        dec.setAuthTag(Buffer.from(env.tag, "base64"));
        const plain = Buffer.concat([dec.update(Buffer.from(env.data, "base64")), dec.final()]).toString("utf8");
        secrets = JSON.parse(plain) || {};
      }
    } catch {}
    const fromKeychain = (acc) => {
      try {
        return execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", acc, "-w"], { stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).toString("utf8").replace(/\n$/, "");
      } catch { return null; }
    };
    const names = fs.readFileSync(listFile, "utf8").split(/\r?\n/);
    for (const raw of names) {
      const name = raw.trim();
      if (!/^[A-Za-z0-9_]+$/.test(name)) continue;
      const pAcc = `env/${profile}/${name}`;
      const sAcc = `env/shared/${name}`;
      const val = secrets[pAcc] ?? secrets[sAcc] ?? fromKeychain(pAcc) ?? fromKeychain(sAcc);
      if (typeof val === "string" && val.length > 0 && !/[\r\n\0]/.test(val)) {
        process.stdout.write(`${name}=${val}\n`);
      }
    }
  ' "$profile" "$list" "$enc_file" "$key_file" "$service" 2>/dev/null && exit 0
fi

# Fallback if secrets.enc does not exist yet: read directly from macOS Keychain.
lookup_kc() {
  /usr/bin/security find-generic-password -s "$service" -a "$1" -w 2>/dev/null
}
while IFS= read -r name; do
  case "$name" in ''|*[!A-Za-z0-9_]*) continue ;; esac
  value="$(lookup_kc "env/$profile/$name")" || value="$(lookup_kc "env/shared/$name")" || continue
  [ -n "$value" ] && printf '%s=%s\n' "$name" "$value"
done < "$list"
exit 0
