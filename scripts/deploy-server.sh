#!/usr/bin/env bash
# Deploys the compiled legato-server to a standalone target host that already
# runs it as a systemd *user* unit — issue #194. It's the manual update
# procedure as one command, so a deploy can't stop half-done: a deploy by
# hand once lost a round trip to a forgotten `chmod`, since scp drops the
# executable bit.
#
#   scripts/deploy-server.sh [--allow-dirty] [--health-timeout <s>] [--keep-backups <n>] <ssh-host>
#   scripts/deploy-server.sh [--allow-dirty] [--health-timeout <s>] [--keep-backups <n>] --local
#
# Every server on the host that runs the binary is deployed together: each
# legato-server*.service user unit (legato-server, legato-server-<name>,
# legato-server@<name>) whose ExecStart is ~/.local/bin/legato-server. A
# second library on the same machine runs as a unit of its own, with its own
# port and data dir, and a deploy that restarted only one unit would leave
# the other running the old binary until it next restarted. Three kinds of
# unit are left alone, and the probe says which and why:
#   - one whose ExecStart is some other binary, which this deploy doesn't touch
#   - one that's stopped and not enabled, or masked: it runs the new binary
#     whenever it next starts, and a deploy shouldn't start it
#   - a transient one (systemd-run): stopping it deletes it, so it couldn't
#     be started again
#
# Order matters, and is chosen so the servers are down for as little time as
# possible and never left down by a bad binary:
#   1. probe the host: OS/arch, the binary's SHA, and for each server unit
#      its LEGATO_DATA_DIR/LEGATO_PORT and the schema version /health reports
#   2. compile the matching target from a clean tree, at local HEAD
#   3. upload it next to the live binary and run its --version *there* —
#      a wrong-arch or truncated binary fails here, with the servers still up
#   4. stop every server unit, copy each one's legato.db* to a timestamped
#      backup in its own data dir, keep the old binary as
#      legato-server.prev-<sha>, rename the new one into place (mode 755),
#      start every unit
#   5. wait for each server's /health, then require both
#      `legato-server --version` and every /health's gitSha to match local HEAD
#   6. only once every server passed step 5: in each data dir that got a
#      backup, remove all but the newest three deploy-* backups, counting the
#      one this deploy made, which is never removed, and list what went
# On failure after step 4 it prints the last 40 journal lines of each server
# that failed and the exact rollback command, and exits non-zero, having
# removed no backup. No sudo anywhere: everything lives in the deploying
# user's home and their user units.
#
# Each database backup is a full copy, a few MB to a few hundred, and the
# host is often an SD card (#524). --keep-backups <n>, or
# LEGATO_DEPLOY_KEEP_BACKUPS=<n>, keeps n instead of three (at least 1; the
# option wins over the variable). Only directories named
# deploy-<UTC timestamp>[-<sha>] are counted or removed, newest by the
# timestamp in the name; the server's own pre-migration copies beside them
# (legato-v<n>-*.db, three kept by openDb()) are never touched. The previous
# binaries are capped at three in step 4, whatever happens next.
#
# --local runs every host-side step on this machine instead of over SSH. It
# deploys to the local user's own unit, and is also how this script is
# tested without a real host (HOME pointed at a temp dir, fake systemctl and
# journalctl on PATH).

set -euo pipefail

UNIT_PATTERN='legato-server*.service'
HEALTH_PATH=/api/v1/health
REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

usage() {
  echo "usage:"
  sed -n '8,9s/^#//p' "${BASH_SOURCE[0]}"
}

die() {
  echo "deploy-server: $*" >&2
  exit 1
}

step() {
  printf '\n==> %s\n' "$*"
}

allow_dirty=0
local_mode=0
health_timeout=120
keep_backups=${LEGATO_DEPLOY_KEEP_BACKUPS:-3}
keep_backups_from="LEGATO_DEPLOY_KEEP_BACKUPS"
host=""
while (($#)); do
  case $1 in
    --allow-dirty) allow_dirty=1 ;;
    --local) local_mode=1 ;;
    --health-timeout)
      [[ ${2:-} =~ ^[0-9]+$ ]] || die "--health-timeout needs a number of seconds"
      health_timeout=$2
      shift
      ;;
    --keep-backups)
      # Checked with the variable's value below; only a missing value here.
      (($# > 1)) || die "--keep-backups needs a number of deploy backups to keep"
      keep_backups=$2
      keep_backups_from="--keep-backups"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*) die "unknown option $1 (see --help)" ;;
    *)
      [[ -z $host ]] || die "one host at a time — got both '$host' and '$1'"
      host=$1
      ;;
  esac
  shift
done
# Checked before anything runs: a deploy whose prune can't run must not start.
if [[ ! $keep_backups =~ ^[0-9]+$ ]] || ((10#$keep_backups < 1)); then
  die "$keep_backups_from needs a whole number of deploy backups to keep, 1 or more (got '$keep_backups')"
fi
keep_backups=$((10#$keep_backups))
if ((local_mode)); then
  [[ -z $host ]] || die "--local and an ssh host are mutually exclusive"
  host_label="this machine"
else
  [[ -n $host ]] || { usage >&2; exit 2; }
  host_label=$host
fi

# One multiplexed SSH connection for every step: the whole deploy is about
# six round trips, and a Tailscale SSH check or key passphrase should be
# answered once, not six times.
control_dir=$(mktemp -d "${TMPDIR:-/tmp}/legato-deploy.XXXXXX")
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() {
  if ((!local_mode)); then
    ssh -o ControlPath="$control_dir/cm" -O exit "$host" 2>/dev/null || true
  fi
  rm -rf "$control_dir"
}
trap cleanup EXIT
ssh_opts=(-o ControlMaster=auto -o ControlPath="$control_dir/cm" -o ControlPersist=120)

# Runs a bash script on the host with positional arguments. Arguments are
# %q-quoted because ssh flattens its command line into one string for the
# remote shell.
on_host() {
  local script=$1
  shift
  if ((local_mode)); then
    bash -s -- "$@" <<<"$script"
  else
    # shellcheck disable=SC2029 # expanding locally is the point
    ssh "${ssh_opts[@]}" "$host" "bash -s -- $(printf '%q ' "$@")" <<<"$script"
  fi
}

# The command a person would type to run $1 on the host, for the rollback
# hint — quoted for pasting, not for this script.
host_command() {
  if ((local_mode)); then
    printf '%s' "$1"
  else
    printf "ssh %s '%s'" "$host" "$1"
  fi
}

# Shared by the probe and the health wait: fetch a URL on the host with
# whatever it has: a minimal Debian may only have one of curl/wget/python3.
# shellcheck disable=SC2016 # expanded on the host, not here
fetch_fn='
fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsS --max-time 3 "$1"
  elif command -v wget >/dev/null 2>&1; then wget -qO- -T 3 "$1"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import sys,urllib.request;sys.stdout.write(urllib.request.urlopen(sys.argv[1],timeout=3).read().decode())" "$1"
  else return 127
  fi
}
'

# Reads one key=value line from the host scripts' output. Not an associative
# array: macOS still ships bash 3.2.
kv() {
  sed -n "s/^$1=//p" <<<"$2" | head -n 1
}

# Pulls one field out of the /health body without needing jq on either side.
json_field() {
  sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\)\"\{0,1\}[,}].*/\1/p" <<<"$2"
}

# --- 1. probe --------------------------------------------------------------

# Each unit's lines carry a u<n>_ prefix, so one round trip covers them all.
# shellcheck disable=SC2016 # the whole probe is expanded on the host
probe_script=$fetch_fn'
set -u
pattern=$1
echo "home=$HOME"
echo "os=$(uname -s)"
echo "arch=$(uname -m)"
bin=$HOME/.local/bin/legato-server
if [ -x "$bin" ]; then echo "current_version=$("$bin" --version 2>/dev/null | head -n 1)"; fi
# Unit files, enabled or not, and loaded units, which add the instances of a
# template unit. The name is the first word, unless list-units put a status
# mark before it. A template itself (name@.service) never runs. A function,
# because bash 3.2 reads a case pattern'"'"'s ) inside $(...) as its end.
unit_names() {
  {
    systemctl --user list-unit-files --no-legend "$pattern" 2>/dev/null
    systemctl --user list-units --all --no-legend --plain "$pattern" 2>/dev/null
  } | while read -r first second _; do
    case $first in *.service) name=$first ;; *) name=$second ;; esac
    case $name in *@.service | "") ;; *.service) echo "$name" ;; esac
  done | sort -u
}
units=$(unit_names)
n=0
for unit in $units; do
  p=u${n}_
  echo "${p}name=$unit"
  for prop in LoadState ActiveState UnitFileState Transient; do
    echo "${p}$prop=$(systemctl --user show "$unit" -p "$prop" --value 2>/dev/null)"
  done
  echo "${p}exec_start=$(systemctl --user show "$unit" -p ExecStart --value 2>/dev/null | tr "\n" " ")"
  data_dir="" port=""
  for word in $(systemctl --user show "$unit" -p Environment --value 2>/dev/null); do
    case $word in
      LEGATO_DATA_DIR=*) data_dir=${word#LEGATO_DATA_DIR=} ;;
      LEGATO_PORT=*) port=${word#LEGATO_PORT=} ;;
    esac
  done
  # Same fallbacks as server/src/config.ts, so an unset variable here means
  # exactly what it means to the server.
  data_dir=${data_dir:-$HOME/.local/share/legato}
  data_dir=${data_dir//%h/$HOME}
  echo "${p}data_dir=$data_dir"
  echo "${p}port=${port:-8899}"
  echo "${p}health=$(fetch "http://127.0.0.1:${port:-8899}'"$HEALTH_PATH"'" 2>/dev/null)"
  n=$((n + 1))
done
echo "unit_count=$n"
'

step "Probing $host_label"
probe=$(on_host "$probe_script" "$UNIT_PATTERN") || die "couldn't reach $host_label"

remote_home=$(kv home "$probe")
host_os=$(kv os "$probe")
host_arch=$(kv arch "$probe")
[[ -n $remote_home ]] || die "probe of $host_label returned nothing usable:"$'\n'"$probe"
bin_dir=$remote_home/.local/bin
live_bin=$bin_dir/legato-server
old_version=$(kv current_version "$probe")
old_sha=$(sed -n 's/.*(\([^)]*\)).*/\1/p' <<<"$old_version")

# Which of the units this deploy restarts. Parallel arrays, not an
# associative one: macOS still ships bash 3.2, where expanding an empty
# array under `set -u` is also an error, hence the count guards below.
units=() data_dirs=() ports=() unit_states=() old_schemas=() running_shas=() skipped=()
unit_count=$(kv unit_count "$probe")
for ((i = 0; i < ${unit_count:-0}; i++)); do
  name=$(kv "u${i}_name" "$probe")
  load_state=$(kv "u${i}_LoadState" "$probe")
  active_state=$(kv "u${i}_ActiveState" "$probe")
  file_state=$(kv "u${i}_UnitFileState" "$probe")
  exec_start=$(kv "u${i}_exec_start" "$probe")
  if [[ $exec_start != *"path=$live_bin "* && $exec_start != *"path=$live_bin;"* ]]; then
    skipped+=("$name, because its ExecStart doesn't run $live_bin: ${exec_start:-<empty>}")
  elif [[ $load_state != loaded ]]; then
    skipped+=("$name, because it isn't loaded (LoadState=${load_state:-none}); see systemctl --user status $name")
  elif [[ $(kv "u${i}_Transient" "$probe") == yes ]]; then
    skipped+=("$name, because it's transient: stopping it would delete it")
  elif [[ $file_state == masked* ]]; then
    skipped+=("$name, because it's masked")
  elif [[ ($active_state == inactive || $active_state == failed) && $file_state != enabled* ]]; then
    skipped+=("$name, because it's ${file_state:-not enabled} and $active_state; it runs the new binary whenever it next starts")
  else
    health=$(kv "u${i}_health" "$probe")
    units+=("$name")
    data_dirs+=("$(kv "u${i}_data_dir" "$probe")")
    ports+=("$(kv "u${i}_port" "$probe")")
    unit_states+=("${active_state:-unknown}")
    old_schemas+=("$(json_field schemaVersion "$health")")
    running_shas+=("$(json_field gitSha "$health")")
  fi
done
if ((${#units[@]} == 0)); then
  reasons=""
  if ((${#skipped[@]})); then
    for note in "${skipped[@]}"; do reasons+=$'\n'"  skipped $note"; done
  fi
  die "$host_label has no $UNIT_PATTERN user unit to deploy to. This script updates an existing install; it doesn't write the unit (that's #108's installer).$reasons"
fi

case "$host_os/$host_arch" in
  Linux/x86_64 | Linux/amd64) target=linux-x64-baseline ;;
  Linux/aarch64 | Linux/arm64) target=linux-arm64 ;;
  Darwin/arm64) target=darwin-arm64 ;;
  Darwin/x86_64) target=darwin-x64-baseline ;;
  *) die "no compile target for ${host_os:-?} ${host_arch:-?} (server/scripts/compile.ts builds linux-x64-baseline, linux-arm64, darwin-arm64, darwin-x64-baseline, windows-x64-baseline; Windows has no systemd user unit to deploy to)" ;;
esac

echo "host:      $host_os $host_arch -> target $target"
echo "binary:    ${old_version:-no binary at $live_bin}"
for i in "${!units[@]}"; do
  running=""
  # A server started before the binary on disk was installed is still
  # running the old one from memory: what a deploy that missed a unit leaves.
  if [[ -n ${running_shas[i]} && -n $old_sha && ${running_shas[i]} != "$old_sha" ]]; then
    running=", still running ${running_shas[i]}"
  fi
  echo "unit:      ${units[i]} (${unit_states[i]}), port ${ports[i]}${old_schemas[i]:+, schema v${old_schemas[i]}}$running"
  echo "           data dir ${data_dirs[i]}"
done
if ((${#skipped[@]})); then
  for note in "${skipped[@]}"; do echo "skipping:  $note"; done
fi

# --- 2. compile ------------------------------------------------------------

step "Compiling $target at local HEAD"
dirty=$(git -C "$REPO_ROOT" status --porcelain)
if [[ -n $dirty ]]; then
  if ((allow_dirty)); then
    echo "warning: deploying uncommitted changes; the binary will still report HEAD's SHA, so --version can't tell this build from a clean one" >&2
  else
    die "working tree has uncommitted changes — commit them, or pass --allow-dirty:"$'\n'"$dirty"
  fi
fi
# Same command compile.ts uses to stamp the binary, so the comparison in
# step 5 is like for like.
head_sha=$(git -C "$REPO_ROOT" rev-parse --short HEAD)
# The release-pinning variables would stamp a SHA other than HEAD, and
# LEGATO_WEB_DIST would embed a client built from some other checkout.
env -u LEGATO_RELEASE_GIT_SHA -u LEGATO_RELEASE_VERSION -u LEGATO_WEB_DIST \
  npm --prefix "$REPO_ROOT/server" run compile -- "$target"
artifact=$REPO_ROOT/server/dist/$target/legato-server
[[ -f $artifact ]] || die "compile reported success but $artifact doesn't exist"
if [[ $old_sha == "$head_sha" ]]; then
  echo "note: $host_label already runs $head_sha; redeploying the same commit"
fi

# --- 3. upload and pre-flight ---------------------------------------------

staged_name=legato-server.new-$head_sha
step "Uploading to $bin_dir/$staged_name"
# Piped through ssh rather than scp: one connection, and the chmod happens
# in the same command as the write, so it can't be the step that's skipped.
# shellcheck disable=SC2016 # expanded on the host
upload_script='set -eu; mkdir -p "$1"; cat > "$1/$2.part"; chmod 755 "$1/$2.part"; mv -f "$1/$2.part" "$1/$2"'
if ((local_mode)); then
  bash -c "$upload_script" upload "$bin_dir" "$staged_name" <"$artifact"
else
  # shellcheck disable=SC2029
  ssh "${ssh_opts[@]}" "$host" "bash -c $(printf '%q' "$upload_script") upload $(printf '%q ' "$bin_dir" "$staged_name")" <"$artifact"
fi
# shellcheck disable=SC2016
staged_version=$(on_host '"$1" --version' "$bin_dir/$staged_name") ||
  die "the uploaded binary won't run on $host_label (wrong architecture, or a truncated upload?). Nothing was stopped; $bin_dir/$staged_name is left for inspection."
[[ $staged_version == *"($head_sha)"* ]] ||
  die "uploaded binary reports '$staged_version', expected $head_sha. Nothing was stopped."
echo "$staged_version runs on $host_label"

# --- 4. install ------------------------------------------------------------

timestamp=$(date -u +%Y%m%dT%H%M%SZ)
# The same name in every server's data dir: <data dir>/backups/$backup_name.
backup_name=deploy-$timestamp${old_sha:+-$old_sha}
prev_bin=$live_bin.prev-${old_sha:-unknown}

# shellcheck disable=SC2016 # the whole install runs on the host
install_script='
set -euo pipefail
bin_dir=$1 staged=$2 prev=$3 backup_name=$4
shift 4
units=() data_dirs=()
while (($#)); do units+=("$1"); data_dirs+=("$2"); shift 2; done
live=$bin_dir/legato-server
# Every unit gets its start, even after one fails: a server that won'"'"'t
# come up mustn'"'"'t keep the others down.
start_all() {
  local unit failed=0
  for unit in "${units[@]}"; do
    systemctl --user start "$unit" || { echo "could not start $unit" >&2; failed=1; }
  done
  return "$failed"
}
# Until the rename below, the old binary is still in place, so any failure
# (a full disk during a DB copy, say) can safely bring the old servers back.
trap '"'"'echo "install failed before the new binary went in; starting the previous one again" >&2; start_all || true; exit 1'"'"' ERR
systemctl --user stop "${units[@]}"
shopt -s nullglob
for i in "${!units[@]}"; do
  backup_dir=${data_dirs[i]}/backups/$backup_name
  mkdir -p "$backup_dir"
  dbs=("${data_dirs[i]}"/legato.db*)
  if ((${#dbs[@]})); then cp -p "${dbs[@]}" "$backup_dir"/; fi
  echo "backed up ${#dbs[@]} file(s) of ${units[i]} to $backup_dir"
done
if [ -e "$live" ]; then cp -p "$live" "$prev"; echo "kept previous binary as $prev"; fi
mv -f "$bin_dir/$staged" "$live"
trap - ERR
chmod 755 "$live"
# Keep the three newest previous binaries (matching the server'"'"'s own
# pre-migration backup policy); each is tens of MB on what is often an SD card.
# Guarded on the count: with nullglob, an empty match would hand ls no
# arguments and it would list the working directory instead.
prevs=("$bin_dir"/legato-server.prev-*)
if ((${#prevs[@]} > 3)); then
  ls -1t -- "${prevs[@]}" | tail -n +4 | while IFS= read -r old; do rm -f -- "$old"; done
fi
# 3: the new binary is in place, but a unit wouldn'"'"'t start. Step 5 still
# checks every server, so the report says which ones are up.
start_all || exit 3
'

step "Installing on $host_label"
install_args=()
for i in "${!units[@]}"; do install_args+=("${units[i]}" "${data_dirs[i]}"); done
install_ok=1
if on_host "$install_script" "$bin_dir" "$staged_name" "$prev_bin" "$backup_name" "${install_args[@]}"; then
  :
elif (($? != 3)); then
  install_ok=0
fi

# --- 5. verify -------------------------------------------------------------

# shellcheck disable=SC2016 # expanded on the host
wait_script=$fetch_fn'
set -u
unit=$1 url=$2 timeout=$3 bin=$4
deadline=$(( $(date +%s) + timeout ))
body=""
while [ "$(date +%s)" -lt "$deadline" ]; do
  if body=$(fetch "$url" 2>/dev/null) && [ -n "$body" ]; then break; fi
  body=""
  # A failed Condition (say ConditionPathIsMountPoint= on a library mount
  # such as /mnt/music) leaves the unit inactive without an error; waiting
  # longer will not help.
  if [ "$(systemctl --user show "$unit" -p ConditionResult --value 2>/dev/null)" = no ]; then break; fi
  # Nor will a unit that failed or stopped. One gated on a mount and set to
  # restart reads "activating" between tries, so it gets the whole wait.
  case $(systemctl --user show "$unit" -p ActiveState --value 2>/dev/null) in failed | inactive) break ;; esac
  sleep 1
done
echo "health=$body"
echo "version=$("$bin" --version 2>&1 | head -n 1)"
echo "active_state=$(systemctl --user show "$unit" -p ActiveState --value 2>/dev/null)"
echo "condition=$(systemctl --user show "$unit" -p ConditionResult --value 2>/dev/null)"
'

new_schemas=() failures=() failed_units=()
if ((install_ok)); then
  step "Waiting up to ${health_timeout}s for $HEALTH_PATH"
  for i in "${!units[@]}"; do
    unit=${units[i]} port=${ports[i]}
    after=$(on_host "$wait_script" "$unit" "http://127.0.0.1:$port$HEALTH_PATH" "$health_timeout" "$live_bin" || true)
    after_health=$(kv health "$after")
    after_version=$(kv version "$after")
    after_active=$(kv active_state "$after")
    after_condition=$(kv condition "$after")
    health_sha=$(json_field gitSha "$after_health")
    new_schemas[i]=$(json_field schemaVersion "$after_health")
    echo "$unit, port $port"
    echo "  --version: ${after_version:-<no output>}"
    echo "  /health:   ${after_health:-<no answer>}"
    failure=""
    if [[ $after_condition == no ]]; then
      failure="the unit was skipped because a Condition failed — if the unit is gated on a mount point, check the drive is mounted"
    elif [[ -z $after_health && ($after_active == failed || $after_active == inactive) ]]; then
      failure="the unit is $after_active, and nothing answered $HEALTH_PATH on port $port"
    elif [[ -z $after_health ]]; then
      failure="no answer from $HEALTH_PATH on port $port within ${health_timeout}s (unit ${after_active:-unknown})"
    elif [[ $after_version != *"($head_sha)"* ]]; then
      failure="installed binary reports '$after_version', expected $head_sha"
    elif [[ $health_sha != "$head_sha" ]]; then
      failure="the server answering on port $port reports gitSha '$health_sha', expected $head_sha — is another process holding that port?"
    fi
    if [[ -n $failure ]]; then
      failures+=("$unit: $failure")
      failed_units+=("$unit")
    fi
  done
else
  failures+=("the install step on $host_label failed (see its output above)")
  failed_units=("${units[@]}")
fi

# --- rollback hint ---------------------------------------------------------

# Every server goes back together, since they share the one binary.
print_rollback() {
  local unit_list="${units[*]}"
  local restore_bin="cp -p $prev_bin $live_bin"
  local restore_dbs="" i dir old new moved=0 unknown=0
  if [[ -z $old_sha && -z $old_version ]]; then
    echo "There was no previous binary at $live_bin, so there's nothing to roll back to."
    return
  fi
  for i in "${!units[@]}"; do
    dir=${data_dirs[i]}
    restore_dbs+="rm -f $dir/legato.db-wal $dir/legato.db-shm && cp -p $dir/backups/$backup_name/legato.db* $dir/ && "
    old=${old_schemas[i]} new=${new_schemas[i]:-}
    if [[ -z $old || -z $new ]]; then
      unknown=1
    elif ((new > old)); then
      moved=1
    fi
  done
  echo "Rollback to ${old_sha:-the previous binary}, binary only (when no migration ran):"
  echo "  $(host_command "systemctl --user stop $unit_list && $restore_bin && systemctl --user start $unit_list")"
  echo "Rollback with the database (needed if this deploy applied a migration — the old binary can't read a newer schema; anything written since the deploy is lost):"
  echo "  $(host_command "systemctl --user stop $unit_list && $restore_dbs$restore_bin && systemctl --user start $unit_list")"
  if ((moved)); then
    echo "This deploy moved the schema forward, so use the second one."
  elif ((unknown)); then
    echo "Couldn't compare schema versions for every server; if in doubt, use the second one."
  else
    echo "The schema stayed the same, so the first one is enough."
  fi
}

# --- 6. old backups ---------------------------------------------------------

# Run only after every server passed step 5. Keeps the newest $1 deploy-*
# backups in each data dir, counting $2, the one this deploy made, which it
# never removes even if a clock put an older-looking name on it. Newest is
# by the UTC timestamp in the name, which sorts as text. Two units on one
# data dir name it twice; the second pass finds nothing left to remove.
# shellcheck disable=SC2016 # the whole prune runs on the host
prune_script='
set -euo pipefail
keep=$1 current=$2
shift 2
shopt -s nullglob
for dir in "$@"; do
  names=()
  for path in "$dir"/backups/deploy-*/; do
    name=${path%/}
    name=${name##*/}
    [[ $name =~ ^deploy-[0-9]{8}T[0-9]{6}Z(-.+)?$ ]] || continue
    [[ $name != "$current" ]] || continue
    names+=("$name")
  done
  kept=1 removed=0
  if ((${#names[@]})); then
    while IFS= read -r name; do
      if ((kept < keep)); then kept=$((kept + 1)); continue; fi
      size=$(du -sh -- "$dir/backups/$name" 2>/dev/null | awk "{print \$1}") || size=""
      rm -rf -- "${dir:?}/backups/$name"
      echo "removed $dir/backups/$name${size:+ ($size)}"
      removed=$((removed + 1))
    done < <(printf "%s\n" "${names[@]}" | sort -r)
  fi
  if ((removed == 0)); then echo "nothing to remove in $dir/backups ($kept deploy backup(s), keeping up to $keep)"; fi
done
'

if ((${#failures[@]} == 0)); then
  step "Deployed $head_sha to $host_label"
  for i in "${!units[@]}"; do
    echo "${units[i]}: schema v${old_schemas[i]:-?} -> v${new_schemas[i]:-?}, DB backup ${data_dirs[i]}/backups/$backup_name"
  done
  step "Keeping the newest $keep_backups deploy backup(s) in each data dir"
  # The deploy itself succeeded, so a prune that fails only warns: the
  # servers are up, and leaving backups behind is the safe way to fail.
  on_host "$prune_script" "$keep_backups" "$backup_name" "${data_dirs[@]}" ||
    echo "warning: couldn't remove old deploy backups on $host_label (see above); the deploy itself succeeded" >&2
  echo
  print_rollback
  exit 0
fi

echo >&2
echo "deploy-server: FAILED" >&2
for failure in "${failures[@]}"; do echo "  $failure" >&2; done
for unit in "${failed_units[@]}"; do
  step "Last 40 lines of the $unit journal" >&2
  # shellcheck disable=SC2016 # expanded on the host
  on_host 'journalctl --user-unit "$1" -n 40 --no-pager' "$unit" >&2 || echo "(journalctl failed)" >&2
done
echo >&2
print_rollback >&2
exit 1
