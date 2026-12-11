"""
backup_restore.py - Step 12: backup and recovery for the Library Data Warehouse (XAMPP / MariaDB)
Works WITHOUT changing any XAMPP setting (no binary log needed).

    python 07_Security_Documentation\\backup_restore.py full            weekly FULL backup (all 3 databases)
    python 07_Security_Documentation\\backup_restore.py incremental     daily INCREMENTAL: only what changed since the last backup
    python 07_Security_Documentation\\backup_restore.py differential    DIFFERENTIAL: everything changed since the last FULL
    python 07_Security_Documentation\\backup_restore.py list            show the backup chain
    python 07_Security_Documentation\\backup_restore.py verify          check every file's SHA-256 checksum and that it decrypts
    python 07_Security_Documentation\\backup_restore.py restore [name]  restore the last full + the changes up to [name] (default: latest)

How "changed" is found: every fact row carries the ETL batch_id that loaded or updated it, and the audit
log has an increasing audit_id. The last backed-up batch_id / audit_id is the backup's WATERMARK
(same idea as the incremental ETL). Changed rows are written as REPLACE INTO, so new rows are added
and updated rows (e.g. a returned book) overwrite the old version.
Every file is compressed (gzip), encrypted (AES via Fernet) and has a SHA-256 checksum.
The encryption key (backup.key) must be kept apart from the backups - without it nothing can be restored.

Settings (environment variables, defaults in brackets):
  DW_BACKUP_DIR [LibraryDW\\backups]   DW_BACKUP_KEY [LibraryDW\\backups_key\\backup.key]
  Copy backups_key\\backup.key to a USB stick too: in real life the key never sits next to the backups.
  DW_MYSQL_BIN  [C:\\xampp\\mysql\\bin]   DW_ROOT_PASSWORD []   DW_SOCKET (optional)
"""
import gzip, hashlib, json, os, subprocess, sys
from datetime import datetime
from cryptography.fernet import Fernet

WIN = os.name == "nt"
BIN = os.environ.get("DW_MYSQL_BIN", r"C:\xampp\mysql\bin" if WIN else "/usr/bin")
MYSQL = os.environ.get("DW_MYSQL", os.path.join(BIN, "mysql.exe" if WIN else "mysql"))
DUMP = os.environ.get("DW_MYSQLDUMP", os.path.join(BIN, "mysqldump.exe" if WIN else "mysqldump"))
PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))                              # the LibraryDW folder
BDIR = os.environ.get("DW_BACKUP_DIR", os.path.join(PROJECT, "backups"))                          # LibraryDW\backups
KEYF = os.environ.get("DW_BACKUP_KEY", os.path.join(PROJECT, "backups_key", "backup.key"))        # LibraryDW\backups_key (separate folder)
STATE = os.path.join(BDIR, "backup_chain.json")
DATABASES = ["library_dw", "library_staging", "library_secure"]
DIMENSIONS = ["dim_date", "dim_time_slot", "dim_department", "dim_user_type", "dim_student", "dim_book",
              "dim_digital_resource", "dim_room", "dim_purpose", "sec_user_department"]
FACTS = ["fact_book_loan", "fact_digital_usage", "fact_room_booking"]


def auth():
    a = ["-u", "root"]
    if os.environ.get("DW_ROOT_PASSWORD"):
        a.append("--password=" + os.environ["DW_ROOT_PASSWORD"])
    if os.environ.get("DW_SOCKET"):
        a += ["-S", os.environ["DW_SOCKET"]]
    return a


def sql(query):
    """Run one query as root and return the first value."""
    out = subprocess.run([MYSQL] + auth() + ["-N", "-B", "-e", query], capture_output=True, text=True)
    if out.returncode:
        sys.exit("MySQL error: " + out.stderr.strip())
    return out.stdout.strip()


def dump(args):
    out = subprocess.run([DUMP] + auth() + args, capture_output=True)
    if out.returncode:
        sys.exit("mysqldump error: " + out.stderr.decode(errors="replace").strip())
    return out.stdout


def key():
    if not os.path.exists(KEYF):
        os.makedirs(os.path.dirname(KEYF), exist_ok=True)
        open(KEYF, "wb").write(Fernet.generate_key())
        print(f"New backup key created: {KEYF}  - KEEP A COPY OF IT SOMEWHERE SAFE")
    return Fernet(open(KEYF, "rb").read())


def chain():
    return json.load(open(STATE)) if os.path.exists(STATE) else []


def save(kind, data):
    """gzip -> encrypt -> write file + checksum, and add it to the backup chain."""
    os.makedirs(BDIR, exist_ok=True)
    name = f"{datetime.now():%Y%m%d_%H%M%S}_{kind}"
    blob = key().encrypt(gzip.compress(data))
    path = os.path.join(BDIR, name + ".sql.gz.enc")
    open(path, "wb").write(blob)
    entry = {"name": name, "type": kind, "file": os.path.basename(path), "sha256": hashlib.sha256(blob).hexdigest(),
             "bytes": len(blob), "created": datetime.now().isoformat(timespec="seconds"),
             "last_batch": int(sql("SELECT COALESCE(MAX(batch_id),0) FROM library_staging.etl_batch") or 0),
             "last_audit": int(sql("SELECT COALESCE(MAX(audit_id),0) FROM library_dw.audit_log") or 0),
             "loans": int(sql("SELECT COUNT(*) FROM library_dw.fact_book_loan"))}
    c = chain() + [entry]
    json.dump(c, open(STATE, "w"), indent=2)
    print(f"{kind.upper()} backup {name}: {len(data)/1e6:.1f} MB of SQL -> {len(blob)/1e6:.2f} MB encrypted")
    print(f"  watermark: ETL batch {entry['last_batch']}, audit id {entry['last_audit']}, {entry['loans']} loans in warehouse")
    print(f"  file: {path}")
    return entry


def full():
    data = dump(["--single-transaction", "--routines", "--triggers", "--add-drop-database", "--databases"] + DATABASES)
    save("full", data)


def changes_since(base):
    """SQL that brings a restored copy from <base> up to now."""
    full_loads = sql(f"SELECT COUNT(*) FROM library_staging.etl_batch WHERE batch_id > {base['last_batch']} AND load_type = 'FULL'")
    if int(full_loads):
        sys.exit("A FULL ETL load ran since the last backup (all fact rows were rebuilt) - take a FULL backup instead.")
    common = ["--single-transaction", "--no-create-info", "--replace", "--skip-triggers"]
    parts = [b"SET FOREIGN_KEY_CHECKS = 0;\nUSE library_dw;\n"]
    parts.append(dump(common + ["library_dw"] + DIMENSIONS + ["library_usage_fact"]))           # small: whole tables
    for t in FACTS:                                                                            # big: changed rows only
        parts.append(dump(common + [f"--where=batch_id > {base['last_batch']}", "library_dw", t]))
    parts.append(dump(common + [f"--where=audit_id > {base['last_audit']}", "library_dw", "audit_log"]))
    parts.append(b"\nUSE library_staging;\n")
    parts.append(dump(common + ["library_staging", "etl_watermark"]))
    for t in ("etl_batch", "etl_error_log", "etl_dq_metrics"):
        parts.append(dump(common + [f"--where=batch_id > {base['last_batch']}", "library_staging", t]))
    parts.append(b"\nSET FOREIGN_KEY_CHECKS = 1;\n")
    return b"\n".join(parts)


def incremental(kind):
    c = chain()
    if not any(e["type"] == "full" for e in c):
        sys.exit("No full backup yet - run 'full' first.")
    last_full = max(i for i, e in enumerate(c) if e["type"] == "full")
    base = c[-1] if kind == "incremental" else c[last_full]     # incremental: since ANY last backup; differential: since last FULL
    print(f"{kind}: changes since {base['name']} (ETL batch > {base['last_batch']})")
    save(kind, changes_since(base))


def read(entry):
    blob = open(os.path.join(BDIR, entry["file"]), "rb").read()
    if hashlib.sha256(blob).hexdigest() != entry["sha256"]:
        sys.exit(f"CHECKSUM MISMATCH in {entry['file']} - file is damaged or was changed")
    return gzip.decompress(key().decrypt(blob))


def verify():
    for e in chain():
        read(e)
        print(f"  OK  {e['name']:<28} {e['bytes']/1e6:6.2f} MB  sha256 {e['sha256'][:16]}...")
    print("All backups verified.")


def plan(target=None):
    """Recovery chain: last full before the target, then either the differential or the incrementals."""
    c = chain()
    t = len(c) - 1 if target is None else next(i for i, e in enumerate(c) if e["name"] == target)
    f = max(i for i in range(t + 1) if c[i]["type"] == "full")
    steps = [c[f]]
    for i in range(f + 1, t + 1):
        if c[i]["type"] == "differential":
            steps = [c[f], c[i]]                      # a differential replaces all incrementals before it
        else:
            steps.append(c[i])
    return steps


def restore(target=None):
    steps = plan(target)
    print("Restore plan: " + "  ->  ".join(f"{e['name']}" for e in steps))
    for e in steps:
        data = read(e)
        # @dw_restore tells the audit triggers that rows are being replayed from a backup, not changed by a person
        r = subprocess.run([MYSQL] + auth(), input=b"SET @dw_restore = 1;\n" + data, capture_output=True)
        if r.returncode:
            sys.exit(f"Restore failed at {e['name']}: " + r.stderr.decode(errors="replace").strip())
        print(f"  applied {e['type']:<12} {e['name']}")
    sql(f"INSERT INTO library_dw.audit_log (db_user, action, object_name, detail) VALUES (USER(), 'RESTORE', 'library_dw', "
        f"'restored up to {steps[-1]['name']} ({len(steps)} backup files)')")
    print(f"Restored. Loans now in warehouse: {sql('SELECT COUNT(*) FROM library_dw.fact_book_loan')} "
          f"(expected {steps[-1]['loans']} from the backup record)")


def show():
    print(f"Backup folder: {BDIR}\nKey file:      {KEYF}\n")
    for e in chain():
        print(f"  {e['name']:<28} {e['type']:<12} batch<= {e['last_batch']:<4} loans {e['loans']:<6} {e['bytes']/1e6:6.2f} MB")
    if chain():
        print("\nIf you restore the latest now, it would apply: " + " -> ".join(e["name"] for e in plan()))


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "list"
    {"full": full, "incremental": lambda: incremental("incremental"), "differential": lambda: incremental("differential"),
     "verify": verify, "list": show, "restore": lambda: restore(sys.argv[2] if len(sys.argv) > 2 else None)}.get(
        cmd, lambda: sys.exit(__doc__))()
