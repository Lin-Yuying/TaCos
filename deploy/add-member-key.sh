#!/usr/bin/env bash
# Gives one person's computer the tunnel to TaCos and nothing else: no shell, no other port.
#   sudo /opt/tacos/deploy/add-member-key.sh "ssh-ed25519 AAAA... tacos"
set -euo pipefail

KEY="${1:?usage: add-member-key.sh \"<public key line>\"}"
PORT="$(sed -n 's/^PORT=//p' /etc/tacos/env)"
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65534 ]; then
  echo "Invalid PORT in /etc/tacos/env." >&2
  exit 1
fi
FILE=/home/tacos/.ssh/authorized_keys

# Checked as a whole: reject newlines/CR/control chars and validate with ssh-keygen.
if [[ "$KEY" == *$'\n'* || "$KEY" == *$'\r'* ]] || ! printf '%s\n' "$KEY" | grep -Eq '^ssh-(ed25519|rsa) [A-Za-z0-9+/=]+( [^"[:cntrl:]]*)?$'; then
  echo "That does not look like one public key line." >&2
  exit 1
fi
if ! printf '%s\n' "$KEY" | ssh-keygen -lf /dev/stdin >/dev/null 2>&1; then
  echo "Public key failed ssh-keygen validation." >&2
  exit 1
fi
BODY="$(printf '%s' "$KEY" | cut -d' ' -f2)"
if awk -v body="$BODY" '{for(i=1;i<=NF;i++) if($i==body) found=1} END{exit !found}' "$FILE" 2>/dev/null; then
  echo "Already added."
  exit 0
fi
# The realtime document socket sits one port above the app.
printf 'restrict,port-forwarding,permitopen="127.0.0.1:%s",permitopen="127.0.0.1:%s" %s\n' "$PORT" "$((PORT + 1))" "$KEY" >> "$FILE"
echo "Added."
