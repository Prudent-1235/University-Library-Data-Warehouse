# Step 5 - EXTRACT: copy the source files, unchanged, into the raw staging tables
#   python 04_ETL_Files\load_raw.py
import os
import pandas as pd
import pymysql

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "09_Source_Data")


def connect():
    # XAMPP default: user root, empty password, port 3306
    kw = dict(user=os.environ.get("DW_USER", "root"), password=os.environ.get("DW_PASSWORD", ""),
              database="library_staging", charset="utf8mb4", autocommit=False)
    if os.environ.get("DW_SOCKET"):
        kw["unix_socket"] = os.environ["DW_SOCKET"]
    else:
        kw.update(host="127.0.0.1", port=3306)
    return pymysql.connect(**kw)


def insert_df(cur, table, df, cols, chunk=2000):
    """Insert a DataFrame in chunks; empty cells become NULL."""
    sql = f"INSERT INTO {table} ({','.join('`' + c + '`' for c in cols)}) VALUES ({','.join(['%s'] * len(cols))})"
    data = df[cols].astype(object).where(df[cols].notna(), None).values.tolist()
    for i in range(0, len(data), chunk):
        cur.executemany(sql, data[i:i + chunk])


# ------------------------------------------------------------------ 1. read the files (everything as text)
# keep_default_na=False + na_values=[""] : only a truly empty cell is "missing";
# a value such as "NA" or "null" is kept as text so the ETL can see and log it
read = dict(dtype=str, keep_default_na=False, na_values=[""])
books = pd.read_csv(os.path.join(SRC, "book_transactions.csv"), **read)
rooms = pd.read_csv(os.path.join(SRC, "room_bookings.csv"), **read)
students = pd.read_csv(os.path.join(SRC, "student_master.csv"), dtype=str)

parts = []
for sheet, df in pd.read_excel(os.path.join(SRC, "digital_usage.xlsx"), sheet_name=None, dtype=str).items():
    if sheet == "README":                       # notes sheet, not data
        continue
    df.insert(0, "sheet_name", sheet)           # remember which sheet each row came from
    df.insert(1, "src_row", range(2, len(df) + 2))
    parts.append(df)
digital = pd.concat(parts, ignore_index=True)

# src_row = line number in the original file (line 1 is the header)
books.insert(0, "src_row", range(2, len(books) + 2))
rooms.insert(0, "src_row", range(2, len(rooms) + 2))

# ------------------------------------------------------------------ 2. write them to staging in one transaction
con = connect()
try:
    with con.cursor() as cur:
        cur.execute("INSERT INTO etl_batch (load_type, message) VALUES ('FULL', 'Step 5: raw extract only')")
        batch = cur.lastrowid
        for t in ("stg_book_transactions_raw", "stg_digital_usage_raw", "stg_room_bookings_raw", "stg_student_master"):
            cur.execute(f"DELETE FROM {t}")     # a full extract replaces the previous copy

        insert_df(cur, "stg_book_transactions_raw", books.assign(batch_id=batch),
                  ["batch_id", "src_row", "TransactionID", "StudentID", "BookISBN", "CheckoutDate", "ReturnDate", "Department", "BookCategory"])
        insert_df(cur, "stg_digital_usage_raw", digital.assign(batch_id=batch),
                  ["batch_id", "sheet_name", "src_row", "Date", "UserID", "UserType", "ResourceType", "ResourceTitle", "Faculty", "DownloadCount", "Duration_Minutes"])
        insert_df(cur, "stg_room_bookings_raw", rooms.assign(batch_id=batch),
                  ["batch_id", "src_row", "BookingID", "RoomNumber", "BookingDate", "TimeSlot", "StudentID", "DurationHours", "Purpose"])
        insert_df(cur, "stg_student_master", students, ["StudentID", "Department", "Level", "IntakeYear"])

        total = len(books) + len(digital) + len(rooms) + len(students)
        cur.execute("UPDATE etl_batch SET finished_at = NOW(), status = 'SUCCESS', rows_extracted = %s, rows_loaded = %s "
                    "WHERE batch_id = %s", (total, total, batch))
    con.commit()                                 # all four tables or none
    print(f"Batch {batch} committed")
    print(f"  books    {len(books):>6} rows")
    print(f"  digital  {len(digital):>6} rows  (sheets: {', '.join(digital.sheet_name.unique())})")
    print(f"  rooms    {len(rooms):>6} rows")
    print(f"  students {len(students):>6} rows")
except Exception:
    con.rollback()
    raise
finally:
    con.close()
