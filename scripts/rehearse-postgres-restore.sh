#!/usr/bin/env bash
# Synthetic only: no configurable database destination or imported backup.
set -euo pipefail
if (( $# != 0 )); then
  printf '%s\n' 'Usage: bash scripts/rehearse-postgres-restore.sh (no arguments)' >&2
  exit 64
fi
umask 077
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGPASSFILE PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGCONNECT_TIMEOUT
export LC_ALL=C
schema_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../packages/database/migrations" && pwd)"
work="$(mktemp -d /tmp/dakzo-restore.XXXXXXXX)"
trap 'pg_ctl -D "$work/data" -m immediate -w stop >/dev/null 2>&1 || :; rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
port="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))' >"$work/password"
initdb -D "$work/data" -U rehearsal -A scram-sha-256 --pwfile="$work/password" --encoding=UTF8 --no-locale >"$work/init.log"
printf '127.0.0.1:%s:*:rehearsal:%s\n' "$port" "$(cat "$work/password")" >"$work/pgpass"
rm -- "$work/password"
export PGPASSFILE="$work/pgpass"
pg_ctl -D "$work/data" -l "$work/pg.log" -o "-h 127.0.0.1 -p $port -c unix_socket_directories=''" -w start >/dev/null || { cat "$work/pg.log" >&2; exit 1; }
conn=(-h 127.0.0.1 -p "$port" -U rehearsal)
run() { psql -X -v ON_ERROR_STOP=1 "${conn[@]}" "$@"; }
createdb "${conn[@]}" fixture_source
createdb "${conn[@]}" fixture_restore
for migration in "$schema_dir"/[0-9][0-9][0-9]_*.sql; do
  run -q -1 -d fixture_source -f "$migration"
done
run -q -d fixture_source <<'SQL'
INSERT INTO garages (id,name) VALUES ('10000000-0000-0000-0000-000000000001','Synthetic Alpha'), ('10000000-0000-0000-0000-000000000002','Synthetic Beta');
INSERT INTO customers (garage_id,display_name) SELECT id,name FROM garages;
INSERT INTO vehicles (garage_id,customer_id,make,model,model_year) SELECT garage_id,id,'Synthetic','Reference',2020 FROM customers;
INSERT INTO jobs (garage_id,vehicle_id,reference) SELECT garage_id,id,'DRILL-1' FROM vehicles;
INSERT INTO invoices (garage_id,job_id,reference) SELECT garage_id,id,'INV-DRILL-1' FROM jobs;
INSERT INTO invoice_lines (garage_id,invoice_id,description,quantity,unit_price_cents) SELECT garage_id,id,'Rehearsal labor',1,12500 FROM invoices;
UPDATE invoices SET status='issued', total_cents=12500, issued_at=clock_timestamp(),
  customer_snapshot='{ "name":"Synthetic customer" }', vehicle_snapshot='{ "model":"Synthetic Reference" }';
INSERT INTO payments (garage_id,invoice_id,amount_cents,idempotency_key) SELECT garage_id,id,2500,'REHEARSAL' FROM invoices;
INSERT INTO parts (garage_id,sku,name) SELECT id,'PART-DRILL','Synthetic part' FROM garages;
INSERT INTO stock_movements (garage_id,part_id,delta,reason,idempotency_key) SELECT garage_id,id,3,'Synthetic opening fixture','OPEN-DRILL' FROM parts;
SQL
snapshot() {
  run -At -d "$1" <<'SQL'
SELECT jsonb_build_array(g.name,
  (SELECT count(*) FROM customers c WHERE c.garage_id=g.id),
  (SELECT sum(total_cents) FROM invoices i WHERE i.garage_id=g.id),
  (SELECT sum(amount_cents) FROM payments p WHERE p.garage_id=g.id),
  (SELECT sum(delta) FROM stock_movements s WHERE s.garage_id=g.id))
FROM garages g ORDER BY g.name;
SQL
}
snapshot fixture_source >"$work/before"
printf '%s\n' '["Synthetic Alpha", 1, 12500, 2500, 3]' '["Synthetic Beta", 1, 12500, 2500, 3]' >"$work/expected"
cmp "$work/before" "$work/expected"
start="$(date +%s)"
pg_dump "${conn[@]}" --no-owner --no-acl -Fc -f "$work/fixture.dump" fixture_source
# Only the source gets this post-backup record; it may not appear in the restore.
run -q -d fixture_source -c "INSERT INTO garages (name) VALUES ('Synthetic post-backup sentinel')"
pg_restore "${conn[@]}" --no-owner --no-acl --exit-on-error --single-transaction -d fixture_restore "$work/fixture.dump"
snapshot fixture_restore >"$work/after"
cmp "$work/before" "$work/after"
run -q -d fixture_restore <<'SQL'
DO $rehearsal$
BEGIN
  BEGIN
    INSERT INTO payments (garage_id,invoice_id,amount_cents,idempotency_key)
      SELECT g.id,i.id,100,'FOREIGN_SCOPE_PROBE' FROM garages g CROSS JOIN invoices i
       WHERE g.name='Synthetic Alpha' AND g.id<>i.garage_id;
    RAISE EXCEPTION 'Foreign garage payment was accepted after restore';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END;
$rehearsal$;
SQL
test "$(run -At -d fixture_source -c "SELECT count(*) FROM garages WHERE name='Synthetic post-backup sentinel'")" = 1
printf '{"status":"passed","synthetic":true,"garageCount":2,"invoiceCentsPerGarage":12500,"paymentCentsPerGarage":2500,"stockUnitsPerGarage":3,"sourceSentinelPreserved":true,"foreignPaymentRejected":true,"dumpAndRestoreSeconds":%s}\n' "$(( $(date +%s)-start ))"
