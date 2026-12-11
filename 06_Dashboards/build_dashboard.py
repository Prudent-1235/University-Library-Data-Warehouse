"""
build_dashboard.py - Step 11: exports the warehouse for the dashboards (Executive, Department, Operational).

    python 06_Dashboards\\build_dashboard.py              (run from the LibraryDW folder)
    python 06_Dashboards\\build_dashboard.py --baseline   (forget earlier refreshes: this one becomes the baseline)
    -> writes 06_Dashboards\\data\\dw_data.js        (the data the dashboard page reads)
    -> open 06_Dashboards\\index.html  (double-click, or right-click > "Open with Live Server" in VS Code)
       Bootstrap, icons and ECharts are stored in 06_Dashboards\\assets\\vendor, so no internet is needed.

* Reads the warehouse with the READ-ONLY analyst account (role_analyst) - it cannot change anything.
* No real StudentID leaves the database: only the masked ID (STU-2024-***) is exported.
* Run it again after every ETL load to refresh the numbers.
Connection (environment variables, defaults in brackets):
  DW_HOST [127.0.0.1]  DW_PORT [3306]  DW_DASH_USER [analyst_jane]  DW_DASH_PASSWORD [Analyst#2026!]
"""
import hashlib, json, os, sys, warnings
from datetime import datetime
import pandas as pd
import pymysql

warnings.filterwarnings("ignore")            # pandas warns about non-SQLAlchemy connections; harmless
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "data", "dw_data.js")

kw = dict(user=os.environ.get("DW_DASH_USER", "analyst_jane"), password=os.environ.get("DW_DASH_PASSWORD", "Analyst#2026!"),
          database="library_dw", charset="utf8mb4")
if os.environ.get("DW_SOCKET"):
    kw["unix_socket"] = os.environ["DW_SOCKET"]
else:
    kw.update(host=os.environ.get("DW_HOST", "127.0.0.1"), port=int(os.environ.get("DW_PORT", 3306)))
c = pymysql.connect(**kw)
q = lambda s: pd.read_sql(s, c)
di = lambda col: f"DATEDIFF({col}, '2024-01-01')"          # dates are sent as "days since 1 Jan 2024" (small file)

# ------------------------------------------------------------------ 1. dimensions (labels for filters and charts)
depts = q("SELECT department_key, dept_code, dept_name FROM dim_department ORDER BY department_key"); dix = {k: i for i, k in enumerate(depts.department_key)}
ut = q("SELECT user_type_key, user_type FROM dim_user_type ORDER BY user_type_key"); uix = {k: i for i, k in enumerate(ut.user_type_key)}
books = q("SELECT book_key, isbn, book_category FROM dim_book ORDER BY book_key"); bix = {k: i for i, k in enumerate(books.book_key)}
res = q("SELECT resource_key, resource_title, resource_type FROM dim_digital_resource ORDER BY resource_key"); rix = {k: i for i, k in enumerate(res.resource_key)}
rooms = q("SELECT room_key, room_code FROM dim_room ORDER BY room_code"); mix = {k: i for i, k in enumerate(rooms.room_key)}
slots = q("SELECT slot_key, slot_label, start_hour, day_part FROM dim_time_slot ORDER BY slot_key"); six = {k: i for i, k in enumerate(slots.slot_key)}
purp = q("SELECT purpose_key, purpose FROM dim_purpose ORDER BY purpose_key"); pix = {k: i for i, k in enumerate(purp.purpose_key)}
stu = q("SELECT student_key, student_id_masked, student_level, department_key FROM dim_student")   # masked ID only

# ------------------------------------------------------------------ 2. facts (one compact row per event)
L = q(f"""SELECT {di('d.full_date')} d, f.department_key, f.user_type_key, f.book_key, f.student_key,
                 COALESCE(f.loan_duration_days,-1) dur, f.is_returned ret, f.is_overdue od
          FROM fact_book_loan f JOIN dim_date d ON d.date_key = f.checkout_date_key""")
G = q(f"""SELECT {di('d.full_date')} d, f.department_key, f.user_type_key, f.resource_key, f.student_key, f.download_count n
          FROM fact_digital_usage f JOIN dim_date d ON d.date_key = f.date_key WHERE f.is_outlier = 0""")
R = q(f"""SELECT {di('d.full_date')} d, f.slot_key, f.room_key, f.department_key, f.user_type_key, f.purpose_key, f.duration_hours h
          FROM fact_room_booking f JOIN dim_date d ON d.date_key = f.date_key""")
ndays = int(q("SELECT DATEDIFF('2025-11-30','2024-01-01') + 1 n").n[0])

# ------------------------------------------------------------------ 3. unusual days (same SQL as business query Q13)
anom = q("""
WITH daily AS (
    SELECT d.full_date, d.day_name,
           COALESCE((SELECT SUM(u.usage_count) FROM library_usage_fact u
                     WHERE u.date_key = d.date_key AND u.service_type = 'Physical'), 0) AS loans
    FROM dim_date d
    WHERE d.full_date BETWEEN '2024-01-01' AND '2025-11-30' AND d.is_weekend = 0),
scored AS (
    SELECT *, AVG(loans) OVER w AS expected, STDDEV(loans) OVER w AS sd
    FROM daily
    WINDOW w AS (ORDER BY full_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING))
SELECT full_date, day_name, loans, ROUND(expected, 1) AS expected_loans,
       IF(loans < expected, 'Unusual drop', 'Unusual peak') AS finding
FROM scored
WHERE full_date >= '2024-02-01' AND ABS((loans - expected) / sd) > 2.5
ORDER BY full_date""")

data = {
  "ndays": ndays, "depts": depts[["dept_code", "dept_name"]].values.tolist(), "utypes": ut.user_type.tolist(),
  "books": books[["isbn", "book_category"]].values.tolist(), "res": res[["resource_title", "resource_type"]].values.tolist(),
  "rooms": rooms.room_code.tolist(), "slots": [[r.slot_label, None if pd.isna(r.start_hour) else int(r.start_hour), r.day_part] for r in slots.itertuples()],
  "purposes": purp.purpose.tolist(),
  "students": {int(r.student_key): [r.student_id_masked, dix[r.department_key]] for r in stu.itertuples()},
  "L": [[int(r.d), dix[r.department_key], uix[r.user_type_key], bix[r.book_key], int(r.student_key), int(r.dur), int(r.ret), int(r.od)] for r in L.itertuples()],
  "G": [[int(r.d), dix[r.department_key], uix[r.user_type_key], rix[r.resource_key], int(r.student_key), int(r.n)] for r in G.itertuples()],
  "R": [[int(r.d), six[r.slot_key], mix[r.room_key], dix[r.department_key], uix[r.user_type_key], pix[r.purpose_key], float(r.h)] for r in R.itertuples()],
  "anomalies": [[str(r.full_date)[:10], r.day_name, int(r.loans), float(r.expected_loans), r.finding] for r in anom.itertuples()],
}

# ------------------------------------------------------------------ 4. dashboard logins (same names and roles as the database)
# Only a SHA-256 hash of each password is stored in the page, never the password itself.
users = [("dw_admin", "Admin#2026!", "admin", None, "Library Director (Admin)"),
         ("analyst_jane", "Analyst#2026!", "analyst", None, "Jane - Data Analyst")] + \
        [(f"head_{cd.lower()}", f"Head{cd}#2026!", "dept_head", cd, f"Head of {nm}")
         for cd, nm in depts[["dept_code", "dept_name"]].values if cd != "UNK"]
data["users"] = {u: {"h": hashlib.sha256(p.encode()).hexdigest(), "role": r, "dept": d, "name": n} for u, p, r, d, n in users}

# ------------------------------------------------------------------ 5. health + audit (admin page)
# Read with the ADMIN account: audit_log, ETL batches and the data-change log are not visible to the analyst.
# The page shows this part to the admin role only.
data["generated"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
health = {"ok": False}
try:
    a = pymysql.connect(**{**kw, "user": os.environ.get("DW_ADMIN_USER", "dw_admin"), "password": os.environ.get("DW_ADMIN_PASSWORD", "Admin#2026!")})
    qa = lambda sql: pd.read_sql(sql, a)
    one = lambda sql: qa(sql).iloc[0, 0]
    counts = {t: int(one(f"SELECT COUNT(*) FROM {t}")) for t in ("fact_book_loan", "fact_digital_usage", "fact_room_booking", "library_usage_fact", "dim_student")}
    by_dept = {r.dept_code: int(r.n) for r in qa("""SELECT d.dept_code, COUNT(f.loan_key) n FROM dim_department d
                                                    LEFT JOIN fact_book_loan f ON f.department_key = d.department_key GROUP BY d.dept_code""").itertuples()}
    checks = []
    def check(name, detail_sql, summary_sql, what):
        x, y = int(one(detail_sql) or 0), int(one(summary_sql) or 0)
        checks.append({"name": name, "detail": x, "summary": y, "ok": x == y, "what": what})
    check("Book loans: detail fact = summary fact", "SELECT COUNT(*) FROM fact_book_loan",
          "SELECT SUM(usage_count) FROM library_usage_fact WHERE service_type='Physical'", "fact_book_loan rows vs library_usage_fact (Physical)")
    check("Room bookings: detail fact = summary fact", "SELECT COUNT(*) FROM fact_room_booking",
          "SELECT SUM(usage_count) FROM library_usage_fact WHERE service_type='Room'", "fact_room_booking rows vs library_usage_fact (Room)")
    check("Downloads: detail fact = summary fact", "SELECT SUM(download_count) FROM fact_digital_usage WHERE is_outlier = 0",
          "SELECT SUM(usage_count) FROM library_usage_fact WHERE service_type='Digital'", "fact_digital_usage downloads vs library_usage_fact (Digital)")
    dup = int(one("SELECT COUNT(*) - COUNT(DISTINCT transaction_id) FROM fact_book_loan"))
    checks.append({"name": "No duplicate loans", "detail": dup, "summary": 0, "ok": dup == 0, "what": "duplicate transaction IDs in fact_book_loan"})
    batches = qa("""SELECT batch_id, load_type, status, DATE_FORMAT(started_at,'%Y-%m-%d %H:%i:%s') started, rows_extracted, rows_loaded, rows_rejected,
                           DATE_FORMAT(finished_at,'%Y-%m-%d %H:%i:%s') finished
                    FROM library_staging.etl_batch ORDER BY batch_id DESC LIMIT 60""")
    audit = qa("""SELECT DATE_FORMAT(event_time,'%Y-%m-%d %H:%i:%s') t, db_user u, action a, object_name o, COALESCE(detail,'') d
                  FROM audit_log ORDER BY audit_id DESC LIMIT 400""")
    try:
        changes = qa("""SELECT DATE_FORMAT(event_time,'%Y-%m-%d %H:%i:%s') t, db_user u, statement s
                        FROM v_audit_changes ORDER BY event_time DESC LIMIT 200""")
    except Exception:       # view missing (e.g. restored from a backup taken before security_setup.sql created it)
        changes = pd.DataFrame(columns=["t", "u", "s"])
        print("  note: v_audit_changes not found - run 07_Security_Documentation\\security_setup.sql again")
    logging = {"general_log": int(one("SELECT @@general_log")), "init_connect": bool(str(one("SELECT @@init_connect") or "").strip())}
    health = {"ok": True, "logging": logging, "counts": counts, "by_dept": by_dept, "checks": checks,
              "batches": batches.values.tolist(), "audit": audit.values.tolist(), "changes": changes.values.tolist(),
              "last_batch": int(batches.batch_id.max()) if len(batches) else 0}
    a.close()
except Exception as e:                                   # the dashboard still works without the admin part
    health = {"ok": False, "error": str(e)[:200]}
    print(f"  (admin health/audit part skipped: {e})")

# refresh history: every build is remembered, so a drop between two refreshes can be detected
HIST = os.path.join(HERE, "data", "refresh_history.json")
if "--baseline" in sys.argv and os.path.exists(HIST):     # start the comparison history again from this refresh
    os.remove(HIST)
    print("  history cleared: this refresh is the new baseline")
hist = json.load(open(HIST)) if os.path.exists(HIST) else []
if health.get("ok"):
    hist.append({"t": data["generated"], "counts": health["counts"], "by_dept": health["by_dept"], "last_batch": health["last_batch"],
                 "restores": sum(1 for r in health["audit"] if r[2] == "RESTORE")})
    hist = hist[-40:]
health["history"] = hist

# backup chain written by backup_restore.py (LibraryDW\backups\backup_chain.json)
CHAIN = os.path.join(HERE, "..", "backups", "backup_chain.json")
health["backups"] = json.load(open(CHAIN))[-10:] if os.path.exists(CHAIN) else []
data["health"] = health
os.makedirs(os.path.dirname(OUT), exist_ok=True)
if health.get("ok"):
    json.dump(hist, open(HIST, "w"), indent=1)
js = "/* generated by build_dashboard.py - do not edit */\nwindow.DW=" + json.dumps(data, separators=(",", ":")) + ";\n"
open(OUT, "w", encoding="utf-8").write(js)
c.close()
print(f"Created {OUT}  ({len(js)/1e6:.1f} MB)")
print(f"  {len(L):,} loans, {len(G):,} digital sessions, {len(R):,} room bookings, {len(anom)} unusual days")
print(f"  open 06_Dashboards\\index.html (double-click or Live Server)")
