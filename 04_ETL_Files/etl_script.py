#!/usr/bin/env python3
"""
etl_script.py - ETL pipeline for the University Library Analytics Data Warehouse (MySQL / MariaDB - XAMPP)

Flow:  EXTRACT (3 sources + student master)
       -> STAGE raw text in library_staging
       -> TRANSFORM / CLEANSE in Python (pandas), every rule logged to etl_error_log
       -> LOAD dimensions and facts in library_dw (one transaction)
       -> REBUILD library_usage_fact -> VALIDATE -> COMMIT (or ROLLBACK on any error)

Usage:
  python etl_script.py --mode full
  python etl_script.py --mode incremental --delta-books ../09_Source_Data/incremental/book_transactions_delta.csv

Connection settings (environment variables, defaults in brackets):
  DW_HOST [127.0.0.1]  DW_PORT [3306]  DW_USER [root]  DW_PASSWORD []  DW_SSL [0]
  After the security step:  DW_USER=etl_service  DW_PASSWORD=Etl#2026!
  DW_SOCKET  (optional unix socket)
  StudentID is encrypted inside the database by library_dw.fn_encrypt_student_id once the
  security script has created it; before that student_id_enc is left NULL.
"""
import argparse, os, re, sys, time, traceback
from datetime import datetime
import numpy as np
import pandas as pd
import pymysql

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.environ.get("DW_SRC_DIR", os.path.join(HERE, "..", "09_Source_Data"))
OVERDUE_DAYS = 21
BULK_LIMIT = 500          # a single session with >= 500 downloads is a bulk download (outlier)
REJECT_LIMIT = 0.01       # stop the batch if more than 1% of rows are rejected

# ------------------------------------------------------------------ standardisation maps
DEPT_MAP = {
    "cs": "CS", "computer science": "CS", "compsci": "CS", "comp sci": "CS", "c.s.": "CS",
    "eng": "ENG", "engineering": "ENG", "engr": "ENG", "eng.": "ENG",
    "bus": "BUS", "business": "BUS", "business admin": "BUS", "bus.": "BUS",
    "med": "MED", "medicine": "MED", "health sciences": "MED", "med & health": "MED", "medicine & health sciences": "MED",
    "law": "LAW", "faculty of law": "LAW",
    "edu": "EDU", "education": "EDU", "educ": "EDU",
    "art": "ART", "arts": "ART", "humanities": "ART", "arts & humanities": "ART",
    "sci": "SCI", "science": "SCI", "natural sciences": "SCI", "nat sci": "SCI"}
DEPT_NAME = {"CS": "Computer Science", "ENG": "Engineering", "BUS": "Business", "MED": "Medicine & Health Sciences",
             "LAW": "Law", "EDU": "Education", "ART": "Arts & Humanities", "SCI": "Natural Sciences", "UNK": "Unknown"}
CATEGORY_MAP = {"textbook": "Textbook", "reference": "Reference", "fiction": "Fiction",
                "research monograph": "Research Monograph", "periodical": "Periodical"}
RESOURCE_MAP = {"e-book": "E-book", "ebook": "E-book", "journal": "Journal", "article": "Article", "database": "Database"}
USERTYPE_MAP = {"student": "Undergraduate", "ug student": "Undergraduate", "grad student": "Graduate",
                "graduate student": "Graduate", "postgrad": "Graduate", "faculty": "Faculty", "lecturer": "Faculty", "staff": "Staff"}
PURPOSES = ["Study", "Group Project", "Meeting", "Exam Preparation", "Presentation Practice", "Tutoring"]
# date formats: fixed per source / per Excel sheet (never guessed value by value,
# because 2024-05-03 could be 3 May or 5 March)
BOOK_DATE_FORMATS = ["%Y-%m-%d", "%d/%m/%Y", "%b %d, %Y"]
SHEET_DATE_FORMAT = {"Downloads_2024H1": "%m/%d/%Y", "Downloads_2024H2": "%Y-%d-%m", "Downloads_2025": "%b %d, %Y"}
ROOM_DATE_FORMATS = ["%Y-%m-%d", "%d-%b-%Y"]
STUDENT_RE = re.compile(r"^STU-\d{4}-\d{3}$")


# ================================================================== helpers
class ErrorLog:
    """Collects every rule hit; written to library_staging.etl_error_log at the end of the batch."""
    def __init__(self):
        self.rows = []

    def add(self, source, key, rule, severity, column, value, action):
        self.rows.append((source, None if key is None else str(key)[:60], rule, severity, column,
                          None if value is None or (isinstance(value, float) and np.isnan(value)) else str(value)[:255], action))

    def add_rows(self, source, df, keycol, rule, severity, column, action, valcol=None):
        for k, v in zip(df[keycol], df[valcol or column] if (valcol or column) in df else [None] * len(df)):
            self.add(source, k, rule, severity, column, v, action)

    def count(self, severity):
        return sum(1 for r in self.rows if r[3] == severity)


def log(msg):
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def parse_dates(series, formats):
    s = series.astype("string").str.strip()
    out = pd.Series(pd.NaT, index=s.index, dtype="datetime64[ns]")
    for f in formats:
        m = out.isna() & s.notna()
        out[m] = pd.to_datetime(s[m], format=f, errors="coerce")
    return out


def norm_dept(v):
    if v is None or (isinstance(v, float) and np.isnan(v)) or str(v).strip() == "":
        return None
    return DEPT_MAP.get(str(v).strip().lower())


def isbn_valid(x):
    if not re.fullmatch(r"\d{13}", x or ""):
        return False
    s = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(x[:12]))
    return (10 - s % 10) % 10 == int(x[12])


def to_number(v):
    """'1,250' -> 1250 ; '2,5' -> 2.5 ; '2.5h' -> 2.5 ; 'abc' -> NaN"""
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return np.nan
    s = str(v).strip().lower().replace("h", "").replace(" ", "")
    if re.fullmatch(r"\d+,\d+", s) and len(s.split(",")[1]) != 3:
        s = s.replace(",", ".")
    s = s.replace(",", "")
    try:
        return float(s)
    except ValueError:
        return np.nan


def parse_slot(text):
    """Any time-slot spelling -> standard 2-hour block (08-10 ... 20-22) or day part."""
    t = str(text).strip().upper().replace(" ", "")
    m = re.fullmatch(r"(\d{1,2})(?::00)?(AM|PM)?-(\d{1,2})(?::00)?(AM|PM)?", t)
    if m:
        h = int(m.group(1))
        if m.group(2) == "PM" and h != 12:
            h += 12
        h = max(8, min(20, h - h % 2))
        return f"{h:02d}-{h + 2:02d}"
    return {"MORNING": "MORNING", "AM": "MORNING", "AFTERNOON": "AFTERNOON", "PM": "AFTERNOON", "EVENING": "EVENING"}.get(t)


def connect():
    kw = dict(user=os.environ.get("DW_USER", "root"), password=os.environ.get("DW_PASSWORD", ""),
              charset="utf8mb4", autocommit=False, database="library_staging")
    if os.environ.get("DW_SOCKET"):
        kw["unix_socket"] = os.environ["DW_SOCKET"]
    else:
        kw.update(host=os.environ.get("DW_HOST", "127.0.0.1"), port=int(os.environ.get("DW_PORT", 3306)))
        if os.environ.get("DW_SSL", "0") == "1":          # switched on in the security step
            kw["ssl"] = {"ssl": {}}
    return pymysql.connect(**kw)


def exists(cur, kind, name):
    """True if library_dw has this table / function (the security step adds them later)."""
    if kind == "table":
        cur.execute("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='library_dw' AND TABLE_NAME=%s", (name,))
    else:
        cur.execute("SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='library_dw' AND ROUTINE_NAME=%s", (name,))
    return cur.fetchone()[0] > 0


def insert_df(cur, table, df, cols, chunk=2000):
    sql = f"INSERT INTO {table} ({','.join('`' + c + '`' for c in cols)}) VALUES ({','.join(['%s'] * len(cols))})"
    data = df[cols].astype(object).where(df[cols].notna(), None).values.tolist()
    for i in range(0, len(data), chunk):
        cur.executemany(sql, data[i:i + chunk])


# ================================================================== EXTRACT
def extract(full, delta_books=None):
    log("EXTRACT")
    raw = {"books": pd.read_csv(delta_books or os.path.join(SRC, "book_transactions.csv"), dtype=str, keep_default_na=False, na_values=[""]),
           "students": pd.read_csv(os.path.join(SRC, "student_master.csv"), dtype=str)}
    raw["books"].insert(0, "src_row", range(2, len(raw["books"]) + 2))
    if full:
        parts = []
        for name, df in pd.read_excel(os.path.join(SRC, "digital_usage.xlsx"), sheet_name=None, dtype=str).items():
            if name in SHEET_DATE_FORMAT:
                df.insert(0, "sheet_name", name); df.insert(1, "src_row", range(2, len(df) + 2)); parts.append(df)
        raw["digital"] = pd.concat(parts, ignore_index=True)
        raw["rooms"] = pd.read_csv(os.path.join(SRC, "room_bookings.csv"), dtype=str, keep_default_na=False, na_values=[""])
        raw["rooms"].insert(0, "src_row", range(2, len(raw["rooms"]) + 2))
    for k, v in raw.items():
        log(f"   {k:<9} {len(v):>7,} rows")
    return raw


def stage_raw(cur, raw, batch, full):
    log("STAGE raw data in library_staging")
    if full:
        for t in ("stg_book_transactions_raw", "stg_digital_usage_raw", "stg_room_bookings_raw", "stg_student_master"):
            cur.execute(f"DELETE FROM library_staging.{t}")
    insert_df(cur, "library_staging.stg_book_transactions_raw", raw["books"].assign(batch_id=batch),
              ["batch_id", "src_row", "TransactionID", "StudentID", "BookISBN", "CheckoutDate", "ReturnDate", "Department", "BookCategory"])
    if full:
        insert_df(cur, "library_staging.stg_digital_usage_raw", raw["digital"].assign(batch_id=batch),
                  ["batch_id", "sheet_name", "src_row", "Date", "UserID", "UserType", "ResourceType", "ResourceTitle", "Faculty", "DownloadCount", "Duration_Minutes"])
        insert_df(cur, "library_staging.stg_room_bookings_raw", raw["rooms"].assign(batch_id=batch),
                  ["batch_id", "src_row", "BookingID", "RoomNumber", "BookingDate", "TimeSlot", "StudentID", "DurationHours", "Purpose"])
        insert_df(cur, "library_staging.stg_student_master", raw["students"], ["StudentID", "Department", "Level", "IntakeYear"])


# ================================================================== TRANSFORM
def profile(df, source):
    """Data-quality metrics measured BEFORE cleansing."""
    p = {"rows": len(df)}
    if source == "BOOKS":
        p["duplicate_transaction_ids"] = int(df.TransactionID.duplicated().sum())
        p["department_spellings"] = int(df.Department.dropna().nunique())
        p["missing_department"] = int(df.Department.isna().sum())
        p["non_iso_dates"] = int((~df.CheckoutDate.str.fullmatch(r"\d{4}-\d{2}-\d{2}")).sum())
        p["missing_return_date"] = int(df.ReturnDate.isna().sum())
    elif source == "DIGITAL":
        p["duplicate_rows"] = int(df.duplicated([c for c in df.columns if c not in ("sheet_name", "src_row")]).sum())
        p["faculty_spellings"] = int(df.Faculty.nunique())
        p["resource_type_spellings"] = int(df.ResourceType.nunique())
        p["date_formats"] = 3
        p["missing_duration"] = int(df.Duration_Minutes.isna().sum())
        p["text_download_counts"] = int(pd.to_numeric(df.DownloadCount, errors="coerce").isna().sum())
    else:
        p["duplicate_booking_ids"] = int(df.BookingID.duplicated().sum())
        p["room_number_spellings"] = int(df.RoomNumber.nunique())
        p["timeslot_spellings"] = int(df.TimeSlot.nunique())
        p["missing_student_id"] = int(df.StudentID.isna().sum())
        p["non_iso_dates"] = int((~df.BookingDate.str.fullmatch(r"\d{4}-\d{2}-\d{2}")).sum())
        p["text_durations"] = int(pd.to_numeric(df.DurationHours, errors="coerce").isna().sum())
    return p


def transform_students(raw):
    st = raw["students"].copy()
    st["student_id"] = st.StudentID.str.strip().str.upper()
    st["dept_code"] = st.Department.map(norm_dept).fillna("UNK")
    st["level"] = st.Level.str.strip().str.title()
    st["intake_year"] = pd.to_numeric(st.IntakeYear, errors="coerce")
    return st[["student_id", "dept_code", "level", "intake_year"]]


def transform_books(df, students, err):
    S = "BOOKS"; df = df.copy()
    dup = df[df.duplicated("TransactionID", keep="first")]                                   # DQ-DUP-01
    err.add_rows(S, dup, "TransactionID", "DQ-DUP-01", "INFO", "TransactionID", "Exact duplicate removed")
    df = df.drop_duplicates("TransactionID")
    df["student_id"] = df.StudentID.str.strip().str.upper()                                   # DQ-STD-02
    bad = df[~df.student_id.fillna("").str.match(STUDENT_RE)]
    err.add_rows(S, bad, "TransactionID", "DQ-VAL-01", "REJECT", "StudentID", "Invalid StudentID - rejected")
    df = df.drop(bad.index)
    df["checkout"] = parse_dates(df.CheckoutDate, BOOK_DATE_FORMATS)                          # DQ-DATE-01
    df["return"] = parse_dates(df.ReturnDate, BOOK_DATE_FORMATS)
    n = int((~df.CheckoutDate.str.fullmatch(r"\d{4}-\d{2}-\d{2}")).sum())
    err.add(S, None, "DQ-DATE-01", "INFO", "CheckoutDate", f"{n} rows", "Legacy DD/MM/YYYY and 'Mon DD, YYYY' converted to YYYY-MM-DD")
    bad = df[df.checkout.isna() | (df.ReturnDate.notna() & df["return"].isna())]
    err.add_rows(S, bad, "TransactionID", "DQ-DATE-05", "REJECT", "CheckoutDate", "Unreadable date - rejected")
    df = df.drop(bad.index)
    bad = df[df["return"].notna() & (df["return"] < df.checkout)]                             # DQ-VAL-02
    err.add_rows(S, bad, "TransactionID", "DQ-VAL-02", "REJECT", "ReturnDate", "Return date before checkout - rejected")
    df = df.drop(bad.index)
    err.add(S, None, "DQ-MISS-02", "INFO", "ReturnDate", f"{int(df['return'].isna().sum())} NULL", "Kept NULL and flagged 'Not returned'")
    df["dept_code"] = df.Department.map(norm_dept)                                            # DQ-STD-01
    for (rv, code), n in df[df.Department.notna()].groupby(["Department", "dept_code"]).size().items():
        if rv != DEPT_NAME.get(code):
            err.add(S, None, "DQ-STD-01", "INFO", "Department", rv, f"Standardised to '{DEPT_NAME[code]}' ({n} rows)")
    miss = df.dept_code.isna()                                                                # DQ-MISS-01
    df["dept_imputed"] = miss.astype(int)
    df.loc[miss, "dept_code"] = df.loc[miss, "student_id"].map(students.set_index("student_id").dept_code)
    err.add_rows(S, df[miss], "TransactionID", "DQ-MISS-01", "WARN", "Department", "Missing department taken from student master", valcol="dept_code")
    df["dept_code"] = df.dept_code.fillna("UNK")
    df["isbn"] = df.BookISBN.str.replace("-", "", regex=False).str.strip()                    # DQ-STD-03
    bad = df[~df.isbn.map(isbn_valid)]
    err.add_rows(S, bad, "TransactionID", "DQ-STD-03", "WARN", "BookISBN", "Invalid ISBN - loan kept, linked to 'Unknown book'")
    df.loc[bad.index, "isbn"] = "0000000000000"
    df["book_category"] = df.BookCategory.str.strip().str.lower().map(CATEGORY_MAP).fillna("Unknown")   # DQ-STD-04
    df["TransactionID"] = df.TransactionID.astype(int)
    df = df.sort_values("TransactionID")
    dup = df[df.duplicated(["student_id", "isbn", "checkout"], keep="first")]                 # DQ-DUP-02
    err.add_rows(S, dup, "TransactionID", "DQ-DUP-02", "INFO", "TransactionID", "Logical duplicate (same student, book, date) removed")
    df = df.drop(dup.index)
    return pd.DataFrame({"transaction_id": df.TransactionID, "student_id": df.student_id, "isbn": df.isbn,
                         "checkout_date": df.checkout.dt.date, "return_date": df["return"].dt.date.where(df["return"].notna(), None),
                         "dept_code": df.dept_code, "book_category": df.book_category, "dept_imputed": df.dept_imputed})


def transform_digital(df, err):
    S = "DIGITAL"; df = df.copy()
    df["key"] = df.sheet_name + ":" + df.src_row.astype(str)
    cols = ["Date", "UserID", "UserType", "ResourceType", "ResourceTitle", "Faculty", "DownloadCount", "Duration_Minutes"]
    dup = df[df.duplicated(cols, keep="first")]                                               # DQ-DUP-03
    err.add_rows(S, dup, "key", "DQ-DUP-03", "INFO", "*", "Exact duplicate row removed")
    df = df.drop(dup.index)
    df["usage_date"] = pd.NaT                                                                 # DQ-DATE-02
    for sheet, f in SHEET_DATE_FORMAT.items():
        m = df.sheet_name == sheet
        df.loc[m, "usage_date"] = pd.to_datetime(df.loc[m, "Date"].str.strip(), format=f, errors="coerce")
        err.add(S, sheet, "DQ-DATE-02", "INFO", "Date", f, f"Sheet {sheet}: converted to YYYY-MM-DD")
    bad = df[df.usage_date.isna()]
    err.add_rows(S, bad, "key", "DQ-DATE-05", "REJECT", "Date", "Unreadable date - rejected")
    df = df.drop(bad.index)
    df["download_count"] = df.DownloadCount.map(to_number)                                    # DQ-TYPE-01
    err.add_rows(S, df[df.DownloadCount.astype(str).str.contains(",")], "key", "DQ-TYPE-01", "INFO", "DownloadCount", "Commas removed, converted to INT")
    bad = df[df.download_count.isna() | (df.download_count <= 0)]                             # DQ-VAL-03
    err.add_rows(S, bad, "key", "DQ-VAL-03", "REJECT", "DownloadCount", "Not a positive number - rejected")
    df = df.drop(bad.index)
    df["is_outlier"] = (df.download_count >= BULK_LIMIT).astype(int)                          # DQ-VAL-04
    err.add_rows(S, df[df.is_outlier == 1], "key", "DQ-VAL-04", "WARN", "DownloadCount", "Out of normal range (bulk download) - flagged, excluded from totals")
    df["user_type"] = df.UserType.str.strip().str.lower().map(USERTYPE_MAP)                   # DQ-STD-05
    df["resource_type"] = df.ResourceType.str.strip().str.lower().str.replace(" ", "").map(RESOURCE_MAP)   # DQ-STD-06
    df["dept_code"] = df.Faculty.map(norm_dept)                                               # DQ-STD-01
    for col, srccol, rule in (("user_type", "UserType", "DQ-STD-05"), ("resource_type", "ResourceType", "DQ-STD-06"), ("dept_code", "Faculty", "DQ-STD-01")):
        for (rv, cv), n in df.groupby([srccol, col]).size().items():
            if rv not in (cv, DEPT_NAME.get(cv)):
                err.add(S, None, rule, "INFO", srccol, rv, f"Standardised to '{DEPT_NAME.get(cv, cv)}' ({n} rows)")
        bad = df[df[col].isna()]
        err.add_rows(S, bad, "key", rule, "REJECT", srccol, "Unknown value - rejected", valcol=srccol)
        df = df.drop(bad.index)
    df["duration_minutes"] = df.Duration_Minutes.map(to_number)                               # DQ-MISS-03
    avg = df.groupby("resource_type").duration_minutes.transform("mean")
    df["duration_imputed"] = df.duration_minutes.isna().astype(int)
    df["duration_estimate"] = df.duration_minutes.fillna(avg).round()
    err.add(S, None, "DQ-MISS-03", "WARN", "Duration_Minutes", f"{int(df.duration_imputed.sum())} NULL",
            "Original kept NULL; estimate = average for the resource type; flagged duration_imputed = 1")
    return pd.DataFrame({"usage_date": df.usage_date.dt.date, "user_id": df.UserID.str.strip().str.upper(), "user_type": df.user_type,
                         "resource_type": df.resource_type, "resource_title": df.ResourceTitle.str.strip(), "dept_code": df.dept_code,
                         "download_count": df.download_count.astype(int), "duration_minutes": df.duration_minutes.astype("Int64"),
                         "duration_estimate": df.duration_estimate.astype("Int64"), "duration_imputed": df.duration_imputed,
                         "is_outlier": df.is_outlier})


def transform_rooms(df, err):
    S = "ROOMS"; df = df.copy()
    dup = df[df.duplicated("BookingID", keep="first")]                                        # DQ-DUP-04
    err.add_rows(S, dup, "BookingID", "DQ-DUP-04", "INFO", "BookingID", "Exact duplicate (system error) removed")
    df = df.drop_duplicates("BookingID")
    df["room_code"] = "R" + df.RoomNumber.str.extract(r"(\d{3})", expand=False)               # DQ-STD-07
    for (rv, cv), n in df.groupby(["RoomNumber", "room_code"]).size().items():
        if rv != cv:
            err.add(S, None, "DQ-STD-07", "INFO", "RoomNumber", rv, f"Standardised to '{cv}' ({n} rows)")
    bad = df[df.room_code.isna()]
    err.add_rows(S, bad, "BookingID", "DQ-STD-07", "REJECT", "RoomNumber", "Room number not recognised - rejected")
    df = df.drop(bad.index)
    df["booking_date"] = parse_dates(df.BookingDate, ROOM_DATE_FORMATS)                       # DQ-DATE-03
    err.add(S, None, "DQ-DATE-03", "INFO", "BookingDate", "text", "Converted with STR_TO_DATE-equivalent rules to YYYY-MM-DD")
    bad = df[df.booking_date.isna()]
    err.add_rows(S, bad, "BookingID", "DQ-DATE-05", "REJECT", "BookingDate", "Unreadable date - rejected")
    df = df.drop(bad.index)
    df["slot_code"] = df.TimeSlot.map(parse_slot)                                             # DQ-STD-08
    for (rv, cv), n in df.groupby(["TimeSlot", "slot_code"]).size().items():
        err.add(S, None, "DQ-STD-08", "WARN" if rv.strip().upper() == "PM" else "INFO", "TimeSlot", rv, f"Standard block '{cv}' ({n} rows)")
    bad = df[df.slot_code.isna()]
    err.add_rows(S, bad, "BookingID", "DQ-STD-08", "REJECT", "TimeSlot", "Time slot not recognised - rejected")
    df = df.drop(bad.index)
    df["duration_hours"] = df.DurationHours.map(to_number)                                    # DQ-TYPE-02
    conv = df[pd.to_numeric(df.DurationHours, errors="coerce").isna() & df.duration_hours.notna()]
    err.add_rows(S, conv, "BookingID", "DQ-TYPE-02", "INFO", "DurationHours", "Text converted to DECIMAL")
    bad = df[df.duration_hours.isna() | (df.duration_hours <= 0) | (df.duration_hours > 12)]  # DQ-VAL-05
    err.add_rows(S, bad, "BookingID", "DQ-VAL-05", "REJECT", "DurationHours", "Outside 0-12 hours - rejected")
    df = df.drop(bad.index)
    df["student_id"] = df.StudentID.str.strip().str.upper()                                   # DQ-MISS-04
    err.add(S, None, "DQ-MISS-04", "INFO", "StudentID", f"{int(df.student_id.isna().sum())} NULL", "Walk-in: linked to 'Unknown' student record")
    df["purpose"] = df.Purpose.str.strip().str.title()
    df["BookingID"] = df.BookingID.astype(int)
    df = df.sort_values("BookingID")
    k = df[df.student_id.notna()]                                                             # DQ-DUP-05 (near duplicates)
    dup = k[k.duplicated(["room_code", "booking_date", "slot_code", "student_id"], keep="first")]
    err.add_rows(S, dup, "BookingID", "DQ-DUP-05", "INFO", "BookingID", "Near duplicate (same room, date, time block, student) removed")
    df = df.drop(dup.index)
    return pd.DataFrame({"booking_id": df.BookingID, "room_code": df.room_code, "booking_date": df.booking_date.dt.date,
                         "slot_code": df.slot_code, "student_id": df.student_id, "duration_hours": df.duration_hours, "purpose": df.purpose})


# ================================================================== LOAD
def load_dimensions(cur, students, books, digital, rooms):
    log("LOAD dimensions")
    cur.execute("DROP TEMPORARY TABLE IF EXISTS tmp_student")
    cur.execute("CREATE TEMPORARY TABLE tmp_student (student_id VARCHAR(20), dept_code VARCHAR(5), level VARCHAR(15), intake_year INT)")
    insert_df(cur, "tmp_student", students.rename(columns={}), ["student_id", "dept_code", "level", "intake_year"])
    cur.execute("SELECT COALESCE(MAX(student_key),0) FROM library_dw.dim_student")
    start = cur.fetchone()[0]
    cur.execute("SET @k = %s", (start,))
    enc = "library_dw.fn_encrypt_student_id(t.student_id)" if exists(cur, "function", "fn_encrypt_student_id") else "NULL"
    cur.execute(f"""
        INSERT INTO library_dw.dim_student (student_key, student_id_hash, student_id_masked, student_id_enc, student_level, intake_year, department_key)
        SELECT (@k := @k + 1), SHA2(t.student_id, 256), CONCAT(LEFT(t.student_id, 9), '***'),
               {enc},
               t.level, t.intake_year, d.department_key
        FROM tmp_student t JOIN library_dw.dim_department d ON d.dept_code = t.dept_code
        ON DUPLICATE KEY UPDATE student_level = VALUES(student_level), department_key = VALUES(department_key),
                                student_id_enc = COALESCE(VALUES(student_id_enc), student_id_enc)""")
    # books: category = most frequent category reported for the ISBN
    bk = books[books.isbn != "0000000000000"].groupby("isbn").book_category.agg(lambda s: s.mode().iloc[0]).reset_index()
    cur.executemany("INSERT INTO library_dw.dim_book (isbn, book_category) VALUES (%s,%s) ON DUPLICATE KEY UPDATE book_category = VALUES(book_category)",
                    bk.values.tolist())
    if digital is not None:
        res = digital[["resource_title", "resource_type"]].drop_duplicates()
        cur.executemany("INSERT IGNORE INTO library_dw.dim_digital_resource (resource_title, resource_type) VALUES (%s,%s)", res.values.tolist())
    if rooms is not None:
        rc = sorted(rooms.room_code.unique())
        cur.executemany("INSERT IGNORE INTO library_dw.dim_room (room_code, floor_num) VALUES (%s,%s)", [(r, int(r[1])) for r in rc])


def load_facts(cur, books, digital, rooms, batch, full):
    log("LOAD facts")
    if full:
        for t in ("library_dw.library_usage_fact", "library_dw.fact_book_loan", "library_dw.fact_digital_usage", "library_dw.fact_room_booking",
                  "library_staging.stg_book_loans_clean", "library_staging.stg_digital_usage_clean", "library_staging.stg_room_bookings_clean"):
            cur.execute(f"DELETE FROM {t}")
    else:
        cur.execute("DELETE FROM library_staging.stg_book_loans_clean")
    insert_df(cur, "library_staging.stg_book_loans_clean", books, list(books.columns))
    cur.execute("SELECT MAX(checkout_date) FROM library_staging.stg_book_loans_clean")
    as_of = cur.fetchone()[0]
    cur.execute(f"""
        INSERT INTO library_dw.fact_book_loan (transaction_id, checkout_date_key, return_date_key, student_key, department_key, book_key,
               user_type_key, loan_duration_days, is_returned, is_overdue, batch_id)
        SELECT c.transaction_id, DATE_FORMAT(c.checkout_date,'%%Y%%m%%d'), COALESCE(DATE_FORMAT(c.return_date,'%%Y%%m%%d'), 99991231),
               COALESCE(s.student_key, -1), d.department_key, COALESCE(b.book_key, -1),
               CASE s.student_level WHEN 'Undergraduate' THEN 1 WHEN 'Graduate' THEN 2 ELSE -1 END,
               DATEDIFF(c.return_date, c.checkout_date), c.return_date IS NOT NULL,
               DATEDIFF(COALESCE(c.return_date, %s), c.checkout_date) > {OVERDUE_DAYS}, %s
        FROM library_staging.stg_book_loans_clean c
        JOIN library_dw.dim_department d ON d.dept_code = c.dept_code
        LEFT JOIN library_dw.dim_student s ON s.student_id_hash = SHA2(c.student_id, 256)
        LEFT JOIN library_dw.dim_book b ON b.isbn = c.isbn
        ON DUPLICATE KEY UPDATE return_date_key = VALUES(return_date_key), loan_duration_days = VALUES(loan_duration_days),
               is_returned = VALUES(is_returned), is_overdue = VALUES(is_overdue), batch_id = VALUES(batch_id)""", (as_of, batch))
    n = len(books)      # (the server reports 2 affected rows per updated row, so count the input instead)
    if digital is not None:
        insert_df(cur, "library_staging.stg_digital_usage_clean", digital, list(digital.columns))
        cur.execute("""
            INSERT INTO library_dw.fact_digital_usage (date_key, student_key, department_key, resource_key, user_type_key,
                   download_count, duration_minutes, duration_estimate, duration_imputed, is_outlier, batch_id)
            SELECT DATE_FORMAT(c.usage_date,'%%Y%%m%%d'),
                   IF(c.user_type IN ('Faculty','Staff'), -2, COALESCE(s.student_key, -1)), d.department_key, r.resource_key,
                   CASE c.user_type WHEN 'Undergraduate' THEN 1 WHEN 'Graduate' THEN 2 WHEN 'Faculty' THEN 3 ELSE 4 END,
                   c.download_count, c.duration_minutes, c.duration_estimate, c.duration_imputed, c.is_outlier, %s
            FROM library_staging.stg_digital_usage_clean c
            JOIN library_dw.dim_department d ON d.dept_code = c.dept_code
            JOIN library_dw.dim_digital_resource r ON r.resource_title = c.resource_title AND r.resource_type = c.resource_type
            LEFT JOIN library_dw.dim_student s ON s.student_id_hash = SHA2(c.user_id, 256)""", (batch,))
        n += cur.rowcount
    if rooms is not None:
        insert_df(cur, "library_staging.stg_room_bookings_clean", rooms, list(rooms.columns))
        cur.execute("""
            INSERT INTO library_dw.fact_room_booking (booking_id, date_key, slot_key, room_key, student_key, department_key,
                   purpose_key, user_type_key, duration_hours, is_walk_in, batch_id)
            SELECT c.booking_id, DATE_FORMAT(c.booking_date,'%%Y%%m%%d'), t.slot_key, r.room_key, COALESCE(s.student_key, -1),
                   COALESCE(s.department_key, -1), COALESCE(p.purpose_key, -1),
                   CASE s.student_level WHEN 'Undergraduate' THEN 1 WHEN 'Graduate' THEN 2 ELSE -1 END,
                   c.duration_hours, c.student_id IS NULL, %s
            FROM library_staging.stg_room_bookings_clean c
            JOIN library_dw.dim_time_slot t ON t.slot_code = c.slot_code
            JOIN library_dw.dim_room r ON r.room_code = c.room_code
            LEFT JOIN library_dw.dim_purpose p ON p.purpose = c.purpose
            LEFT JOIN library_dw.dim_student s ON s.student_id_hash = SHA2(c.student_id, 256)""", (batch,))
        n += cur.rowcount
    log(f"   {n:,} fact rows inserted/updated")
    return n


def build_usage_fact(cur):
    cur.execute("DELETE FROM library_dw.library_usage_fact")
    cur.execute("""
        INSERT INTO library_dw.library_usage_fact
        SELECT checkout_date_key, department_key, user_type_key, 'Physical', COUNT(*), COUNT(DISTINCT student_key)
          FROM library_dw.fact_book_loan GROUP BY 1,2,3
        UNION ALL
        SELECT date_key, department_key, user_type_key, 'Digital', SUM(download_count), COUNT(DISTINCT student_key)
          FROM library_dw.fact_digital_usage WHERE is_outlier = 0 GROUP BY 1,2,3
        UNION ALL
        SELECT date_key, department_key, user_type_key, 'Room', COUNT(*), COUNT(DISTINCT student_key)
          FROM library_dw.fact_room_booking GROUP BY 1,2,3""")
    log(f"   library_usage_fact rebuilt ({cur.rowcount:,} rows)")


def validate(cur):
    """Post-load checks. Any failure raises -> whole batch is rolled back."""
    log("VALIDATE")
    checks = {}
    for name, sql in [
        ("duplicate_loans", "SELECT COUNT(*) - COUNT(DISTINCT transaction_id) FROM library_dw.fact_book_loan"),
        ("duplicate_bookings", "SELECT COUNT(*) - COUNT(DISTINCT booking_id) FROM library_dw.fact_room_booking"),
        ("loans_without_department", "SELECT COUNT(*) FROM library_dw.fact_book_loan WHERE department_key = -1"),
        ("usage_fact_vs_loans", "SELECT (SELECT COUNT(*) FROM library_dw.fact_book_loan) - (SELECT SUM(usage_count) FROM library_dw.library_usage_fact WHERE service_type='Physical')"),
        ("usage_fact_vs_bookings", "SELECT (SELECT COUNT(*) FROM library_dw.fact_room_booking) - (SELECT SUM(usage_count) FROM library_dw.library_usage_fact WHERE service_type='Room')")]:
        cur.execute(sql); checks[name] = int(cur.fetchone()[0] or 0)
        log(f"   {name:<26} {checks[name]}")
    if any(checks.values()):
        raise AssertionError(f"Validation failed: {checks}")
    return checks


# ================================================================== MAIN
def run(mode, delta_books=None):
    t0 = time.time(); full = mode == "full"
    conn = connect(); cur = conn.cursor()
    cur.execute("INSERT INTO library_staging.etl_batch (load_type) VALUES (%s)", (mode.upper(),))
    batch = cur.lastrowid; conn.commit()
    log(f"===== ETL batch {batch} ({mode.upper()}) started =====")
    err = ErrorLog()
    try:
        raw = extract(full, delta_books)
        stage_raw(cur, raw, batch, full)
        before = {"BOOKS": profile(raw["books"], "BOOKS")}
        if full:
            before["DIGITAL"] = profile(raw["digital"], "DIGITAL"); before["ROOMS"] = profile(raw["rooms"], "ROOMS")
        log("TRANSFORM")
        students = transform_students(raw)
        books = transform_books(raw["books"], students, err)
        digital = transform_digital(raw["digital"], err) if full else None
        rooms = transform_rooms(raw["rooms"], err) if full else None
        if not full:   # incremental: new loans after the watermark + open loans that are now returned
            cur.execute("SELECT last_key FROM library_staging.etl_watermark WHERE source_system='BOOKS'")
            wm = cur.fetchone()[0]
            cur.execute("SELECT transaction_id FROM library_dw.fact_book_loan WHERE is_returned = 0")
            open_ids = {r[0] for r in cur.fetchall()}
            books = books[(books.transaction_id > wm) | (books.transaction_id.isin(open_ids) & books.return_date.notna())]
            log(f"   after watermark {wm}: {int((books.transaction_id > wm).sum())} new loans, {int((books.transaction_id <= wm).sum())} returns")
        extracted = sum(len(raw[k]) for k in ("books", "digital", "rooms") if k in raw)
        if err.count("REJECT") > REJECT_LIMIT * extracted:
            raise RuntimeError(f"{err.count('REJECT')} rejected rows exceed {REJECT_LIMIT:.0%} - source file looks broken, nothing loaded")
        load_dimensions(cur, students, books, digital, rooms)
        loaded = load_facts(cur, books, digital, rooms, batch, full)
        build_usage_fact(cur)
        checks = validate(cur)
        if full:   # a full load rebuilt the facts from the main file, so the bookmark starts again from there
            cur.execute("DELETE FROM library_staging.etl_watermark WHERE source_system = 'BOOKS'")
        cur.execute("""INSERT INTO library_staging.etl_watermark (source_system, last_key, last_date)
                       SELECT 'BOOKS', MAX(transaction_id), MAX(checkout_date) FROM library_staging.stg_book_loans_clean
                       ON DUPLICATE KEY UPDATE last_key = GREATEST(last_key, VALUES(last_key)), last_date = GREATEST(last_date, VALUES(last_date))""")
        after = {"BOOKS": {"rows": len(books), "duplicate_transaction_ids": 0, "department_spellings": int(books.dept_code.nunique()),
                           "missing_department": int((books.dept_code == "UNK").sum()), "non_iso_dates": 0,
                           "missing_return_date": int(books.return_date.isna().sum())}}
        if full:
            after["DIGITAL"] = {"rows": len(digital), "duplicate_rows": 0, "faculty_spellings": int(digital.dept_code.nunique()),
                                "resource_type_spellings": int(digital.resource_type.nunique()), "date_formats": 1,
                                "missing_duration": int(digital.duration_minutes.isna().sum()), "text_download_counts": 0}
            after["ROOMS"] = {"rows": len(rooms), "duplicate_booking_ids": 0, "room_number_spellings": int(rooms.room_code.nunique()),
                              "timeslot_spellings": int(rooms.slot_code.nunique()), "missing_student_id": int(rooms.student_id.isna().sum()),
                              "non_iso_dates": 0, "text_durations": 0}
        cur.executemany("INSERT INTO library_staging.etl_dq_metrics VALUES (%s,%s,%s,%s,%s)",
                        [(batch, s, m, v, after[s].get(m)) for s in before for m, v in before[s].items()])
        cur.executemany("""INSERT INTO library_staging.etl_error_log (batch_id, source_system, source_key, rule_code, severity, column_name, bad_value, action_taken)
                           VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""", [(batch,) + r for r in err.rows])
        cur.execute("""UPDATE library_staging.etl_batch SET finished_at = NOW(), status = 'SUCCESS', rows_extracted = %s,
                       rows_loaded = %s, rows_rejected = %s, message = %s WHERE batch_id = %s""",
                    (extracted, loaded, err.count("REJECT"), str(checks), batch))
        if exists(cur, "table", "audit_log"):          # created in the security step
            cur.execute("""INSERT INTO library_dw.audit_log (db_user, action, object_name, detail)
                           VALUES (USER(), 'ETL_LOAD', 'library_dw', %s)""", (f"batch {batch} {mode}: {loaded} rows loaded, {err.count('REJECT')} rejected",))
        conn.commit()
        # refresh the optimizer statistics, so queries on the freshly loaded tables use the indexes
        cur.execute("ANALYZE TABLE library_dw.dim_date, library_dw.dim_department, library_dw.dim_user_type, library_dw.dim_student, "
                    "library_dw.dim_book, library_dw.dim_digital_resource, library_dw.dim_room, library_dw.dim_time_slot, library_dw.dim_purpose, "
                    "library_dw.fact_book_loan, library_dw.fact_digital_usage, library_dw.fact_room_booking, library_dw.library_usage_fact")
        cur.fetchall()
        log(f"===== batch {batch} SUCCESS in {time.time() - t0:.1f}s | extracted {extracted:,} | loaded {loaded:,} | rejected {err.count('REJECT')} =====")
    except Exception as e:
        conn.rollback()    # all or nothing: the warehouse keeps its previous good state
        cur.execute("UPDATE library_staging.etl_batch SET finished_at = NOW(), status = 'FAILED', message = %s WHERE batch_id = %s",
                    (f"{type(e).__name__}: {e}\n{traceback.format_exc()[-1500:]}", batch))
        conn.commit()
        log(f"!!!!! batch {batch} FAILED and was rolled back: {e}")
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Library DW ETL")
    ap.add_argument("--mode", choices=["full", "incremental"], default="full")
    ap.add_argument("--delta-books", help="CSV of new / updated book transactions (incremental mode)")
    a = ap.parse_args()
    if a.mode == "incremental" and not a.delta_books:
        sys.exit("--delta-books is required for incremental mode")
    run(a.mode, a.delta_books)
