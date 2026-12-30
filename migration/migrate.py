#!/usr/bin/env python3
"""Import the supplied MySQL tf2items dump into Aiven PostgreSQL.

Safety: drops only public tables whose names begin with pricer_. It does not
DROP/ALTER any fleet_*, proxy_*, scorer_*, or other existing tables.
"""
import csv, io, os, re, sys
from pathlib import Path

try:
    import psycopg
except ImportError:
    print("Missing dependency. Run: pip install 'psycopg[binary]>=3.2'", file=sys.stderr)
    raise SystemExit(2)

ROOT = Path(__file__).resolve().parent
DUMP = ROOT / "dump"
FILES = [
    ("itemsinfo", "tf2items_itemsinfo.sql"),
    ("ks_daily", "tf2items_ks_daily.sql"),
    ("ks_history", "tf2items_ks_history.sql"),
    ("ks_prices", "tf2items_ks_prices.sql"),
    ("listing_history", "tf2items_listing_history.sql"),
    ("market_history_daily", "tf2items_market_history_daily.sql"),
]

# MySQL string escape decoding for the dump's quoted SQL literals.
def decode_mysql_string(s):
    out=[]; i=0
    mapping={'0':'\0','b':'\b','n':'\n','r':'\r','t':'\t','Z':'\x1a','\\':'\\',"'":"'",'"':'"'}
    while i < len(s):
        if s[i] == '\\' and i+1 < len(s):
            i += 1; out.append(mapping.get(s[i], s[i]))
        elif s[i] == "'" and i+1 < len(s) and s[i+1] == "'":
            out.append("'"); i += 1
        else: out.append(s[i])
        i += 1
    return ''.join(out)

def parse_values(sql):
    """Yield tuples from INSERT ... VALUES (...),(...); without splitting quoted commas."""
    pos=0
    while True:
        m=re.search(r'INSERT\s+INTO\s+`?[^`\s]+`?\s+VALUES\s*', sql[pos:], re.I)
        if not m: return
        i=pos+m.end(); n=len(sql); row=[]; val=[]; inq=False; depth=0; token_started=False
        while i<n:
            c=sql[i]
            if inq:
                if c=='\\' and i+1<n:
                    val.append(c); val.append(sql[i+1]); i+=2; continue
                if c=="'":
                    if i+1<n and sql[i+1]=="'": val.extend(["'", "'"]); i+=2; continue
                    inq=False; i+=1; continue
                val.append(c); i+=1; continue
            if c=="'": inq=True; token_started=True; i+=1; continue
            if c=='(' and depth==0:
                depth=1; row=[]; val=[]; token_started=False; i+=1; continue
            if depth==1:
                if c==',':
                    raw=''.join(val).strip(); row.append(None if raw.upper()=='NULL' and not token_started else (decode_mysql_string(raw) if token_started else raw)); val=[]; token_started=False; i+=1; continue
                if c==')':
                    raw=''.join(val).strip(); row.append(None if raw.upper()=='NULL' and not token_started else (decode_mysql_string(raw) if token_started else raw)); yield row
                    row=[]; val=[]; token_started=False; depth=0; i+=1; continue
                if c==';': break
                if not c.isspace() or token_started: val.append(c)
                i+=1; continue
            if c==';': break
            i+=1
        pos=i+1

def count_existing_pricer_tables(cur):
    cur.execute("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'pricer\\_%' ESCAPE '\\' ORDER BY tablename")
    return [r[0] for r in cur.fetchall()]

def main():
    dsn=os.environ.get('DATABASE_URL')
    if not dsn:
        raise SystemExit('Set DATABASE_URL to your Aiven PostgreSQL connection URI (keep the password in an environment variable).')
    # Require TLS for Aiven; do not silently downgrade.
    if 'sslmode=require' not in dsn and 'sslmode=verify-' not in dsn:
        raise SystemExit('DATABASE_URL must include sslmode=require (or verify-ca/verify-full).')
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("CREATE TABLE IF NOT EXISTS public.tf2_stack_migrations (migration_key TEXT PRIMARY KEY, completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), details JSONB NOT NULL DEFAULT '{}'::jsonb)")
            cur.execute("SELECT 1 FROM public.tf2_stack_migrations WHERE migration_key = 'mysql_dump_2026_12_29_v1'")
            if cur.fetchone():
                print('Migration already completed; skipping import and preserving all tables.')
                return
            old=count_existing_pricer_tables(cur)
            print('Existing pricer tables to remove:', ', '.join(old) if old else '(none)')
            print('Other tables are not touched.')
            # Transactional and strictly allowlisted prefix. No wildcard DROP command.
            for name in old:
                cur.execute(psycopg.sql.SQL('DROP TABLE public.{} RESTRICT').format(psycopg.sql.Identifier(name)))
            schema=(ROOT/'schema.sql').read_text(encoding='utf-8')
            for statement in schema.split(';'):
                if statement.strip():
                    cur.execute(statement)
            for table, filename in FILES:
                path=DUMP/filename
                if not path.is_file(): raise FileNotFoundError(path)
                expected=None
                with path.open('r',encoding='utf-8',errors='strict') as f: sql=f.read()
                rows=parse_values(sql)
                count=0
                with cur.copy(f'COPY public.{table} FROM STDIN WITH (FORMAT CSV, NULL \'\\N\')') as cp:
                    buf=io.StringIO()
                    writer=csv.writer(buf, lineterminator='\n')
                    for row in rows:
                        # MySQL's dump includes explicit column-order values for every row.
                        writer.writerow(['\\N' if v is None else v for v in row])
                        count+=1
                        if buf.tell() > 1024*1024:
                            cp.write(buf.getvalue()); buf.seek(0); buf.truncate(0)
                    if buf.tell(): cp.write(buf.getvalue())
                print(f'{table}: imported {count:,} rows')
            # Restore identity sequences to the imported maximum id.
            cur.execute("SELECT setval(pg_get_serial_sequence('ks_history','id'), COALESCE((SELECT MAX(id) FROM ks_history),1), EXISTS(SELECT 1 FROM ks_history))")
            cur.execute("SELECT setval(pg_get_serial_sequence('listing_history','id'), COALESCE((SELECT MAX(id) FROM listing_history),1), EXISTS(SELECT 1 FROM listing_history))")
            expected_counts = {'itemsinfo': 684, 'ks_daily': 6130, 'ks_history': 50931, 'ks_prices': 9114, 'listing_history': 203277, 'market_history_daily': 10816}
            verified = {}
            for table, expected in expected_counts.items():
                cur.execute('SELECT COUNT(*) FROM public.' + psycopg.sql.Identifier(table).as_string(conn))
                actual = cur.fetchone()[0]
                print(f'Verified {table}: {actual:,} rows (expected {expected:,})')
                if actual != expected:
                    raise RuntimeError(f'{table} row-count mismatch: expected {expected}, got {actual}; transaction will roll back')
                verified[table] = actual
            cur.execute("INSERT INTO public.tf2_stack_migrations (migration_key, details) VALUES (%s, %s::jsonb)", ('mysql_dump_2026_12_29_v1', __import__('json').dumps(verified)))
        conn.commit()
    print('Migration committed successfully. Only pricer_* tables were dropped.')

if __name__=='__main__': main()
